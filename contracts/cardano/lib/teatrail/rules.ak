//// Pure business rules for lot passports, SCHEMA v2. No transaction plumbing
//// here, so these are easy to unit-test (see rules_test.ak).
////
//// What the validator CAN check is only what is in the datum. It cannot check
//// that a stored payload matches its digest, read Midnight or Blockfrost, or
//// prove registrations, documents or physical movement (spec section 6.2, 10).

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use teatrail/types.{
  Brokerage, Brokered, DemoManual, Export, Exported, Harvested, LotDatum,
  Midnight, Origin, Processed, Processing, Registry, Sale, Sold, Stage,
}

// ---------------------------------------------------------------- constants

/// Spec section 4: identifiers and reference strings are at most 96 UTF-8 bytes.
pub const max_text_bytes: Int = 96

/// Spec section 4: weights and money are capped at 10^15 integer units.
pub const max_quantity: Int = 1_000_000_000_000_000

/// SHA-256 digests and commitments are exactly 32 bytes.
pub const hash_bytes: Int = 32

pub const schema_version: Int = 2

const day_ms: Int = 86_400_000

// ------------------------------------------------------------------ helpers

/// Non-empty text within the byte cap.
fn text_ok(b: ByteArray) -> Bool {
  let n = bytearray.length(b)
  n > 0 && n <= max_text_bytes
}

/// A positive quantity within the cap.
fn qty_ok(n: Int) -> Bool {
  n > 0 && n <= max_quantity
}

/// Zero or a positive quantity within the cap.
fn qty0_ok(n: Int) -> Bool {
  n >= 0 && n <= max_quantity
}

fn hash_ok(b: ByteArray) -> Bool {
  bytearray.length(b) == hash_bytes
}

/// Spec section 4: totalSaleMinor = (priceMinorPerKg * soldQuantityG + 500) / 1000
/// (half-up to the nearest minor unit; the spec marks the rounding "team approval required").
pub fn total_sale_minor(price_minor_per_kg: Int, quantity_g: Int) -> Int {
  ( price_minor_per_kg * quantity_g + 500 ) / 1000
}

/// The only allowed order: Harvested -> Processed -> Brokered -> Sold -> Exported.
pub fn next_stage(stage: Stage) -> Option<Stage> {
  when stage is {
    Harvested -> Some(Processed)
    Processed -> Some(Brokered)
    Brokered -> Some(Sold)
    Sold -> Some(Exported)
    Exported -> None
  }
}

/// Which role may sign a checkpoint that moves a lot INTO `stage`.
pub fn signers_for(
  registry: Registry,
  stage: Stage,
) -> List<VerificationKeyHash> {
  when stage is {
    Harvested -> registry.estates
    Processed -> registry.factories
    Brokered -> registry.brokers
    Sold -> registry.auctioneers
    Exported -> registry.exporters
  }
}

// ------------------------------------------------------------- group rules

pub fn origin_ok(o: Origin) -> Bool {
  and {
    text_ok(o.estate_id),
    text_ok(o.estate_name),
    text_ok(o.tea_land_registration_no),
    text_ok(o.tea_region),
    text_ok(o.harvest_batch_no),
    o.harvest_day > 0,
    qty_ok(o.green_leaf_weight_g),
    text_ok(o.intended_factory_id),
  }
}

/// MVP accounting (spec 9.1): the factory receives exactly what the estate declared
/// (any mismatch is rejected), made tea is at most accepted leaf, and the dispatched
/// weight equals the made tea. Dates: receipt not before harvest (V08), manufacture
/// not before receipt (V09).
pub fn processing_ok(o: Origin, p: Processing) -> Bool {
  and {
    text_ok(p.factory_id),
    text_ok(p.factory_registration_no),
    p.leaf_received_day >= o.harvest_day,
    // received weight: equal to the estate's declaration (mismatch rejected in the MVP).
    // That it is positive, and that rejected is not above it, are implied by "made tea is
    // positive and at most received minus rejected" below, so they are not checked twice.
    p.received_green_leaf_weight_g == o.green_leaf_weight_g,
    qty0_ok(p.rejected_leaf_weight_g),
    text_ok(p.manufacturing_batch_no),
    p.manufacturing_day >= p.leaf_received_day,
    text_ok(p.tea_type),
    text_ok(p.manufacturing_method),
    text_ok(p.tea_grade),
    qty_ok(p.made_tea_weight_g),
    p.made_tea_weight_g <= p.received_green_leaf_weight_g - p.rejected_leaf_weight_g,
    text_ok(p.factory_invoice_no),
    text_ok(p.selling_mark),
    qty_ok(p.package_count),
    p.dispatch_net_weight_g == p.made_tea_weight_g,
  }
}

/// MVP accounting: broker receipt equals dispatch (weight and package count), the
/// auction quantity is received minus the declared sample (which must leave stock).
pub fn brokerage_ok(p: Processing, b: Brokerage) -> Bool {
  and {
    text_ok(b.broker_id),
    text_ok(b.broker_registration_no),
    text_ok(b.broker_code),
    b.received_day >= p.manufacturing_day,
    b.received_weight_g == p.dispatch_net_weight_g,
    b.received_package_count == p.package_count,
    qty0_ok(b.sample_weight_g),
    b.sample_weight_g < b.received_weight_g,
    text_ok(b.auction_sale_no),
    text_ok(b.auction_lot_no),
    b.auction_quantity_g == b.received_weight_g - b.sample_weight_g,
    b.scheduled_auction_day >= b.received_day,
  }
}

/// MVP: the whole listed lot is sold. A demo-manual sale carries no Midnight ids and
/// a Midnight sale carries both (the spec forbids fabricating a Midnight reference).
pub fn sale_ok(b: Brokerage, s: Sale) -> Bool {
  let source_ok = when s.source is {
    DemoManual -> s.midnight_auction_id == None && s.midnight_result_ref == None
    Midnight ->
      when (s.midnight_auction_id, s.midnight_result_ref) is {
        (Some(a), Some(r)) -> text_ok(a) && text_ok(r)
        _ -> False
      }
  }
  and {
    text_ok(s.auctioneer_id),
    text_ok(s.sale_attempt_id),
    source_ok,
    text_ok(s.winner_id),
    qty_ok(s.winning_price_minor_per_kg),
    s.sold_quantity_g == b.auction_quantity_g,
    s.total_sale_minor == total_sale_minor(
      s.winning_price_minor_per_kg,
      s.sold_quantity_g,
    ),
    s.finalized_at_ms > 0,
    text_ok(s.sale_confirmation_no),
  }
}

/// MVP: the exporter receives and ships exactly what was sold. Receipt is not before
/// the auction was finalised (compared as UTC days) and shipment not before receipt.
/// The three commitments must be present (V17): presence only, never their content.
pub fn export_ok(s: Sale, e: Export) -> Bool {
  and {
    text_ok(e.exporter_id),
    text_ok(e.exporter_registration_no),
    e.received_day >= s.finalized_at_ms / day_ms,
    e.received_weight_g == s.sold_quantity_g,
    text_ok(e.final_product_batch_no),
    bytearray.length(e.destination_country) == 2,
    e.exported_weight_g == e.received_weight_g,
    e.shipment_day >= e.received_day,
    hash_ok(e.shipment_commitment),
    hash_ok(e.authorization_commitment),
    hash_ok(e.cusdec_commitment),
  }
}

// ------------------------------------------------------------------ mint

/// A freshly minted lot: Harvested, held by the estate, only the origin group filled,
/// exactly one digest. (Registry membership and the signature are checked by the validator.)
pub fn valid_new_lot(d: LotDatum, lot_name: ByteArray) -> Bool {
  and {
    d.schema_version == schema_version,
    d.lot_name == lot_name,
    text_ok(d.lot_id),
    d.stage == Harvested,
    d.holder == d.estate,
    origin_ok(d.origin),
    d.processing == None,
    d.brokerage == None,
    d.sale == None,
    d.export == None,
    list.length(d.checkpoint_digests) == 1,
    list.all(d.checkpoint_digests, hash_ok),
  }
}

// ------------------------------------------------------------ transitions

/// The new digest list is the old one plus exactly one 32-byte digest at the end.
pub fn digests_advance(old: List<ByteArray>, new: List<ByteArray>) -> Bool {
  let n = list.length(old)
  and {
    list.length(new) == n + 1,
    list.take(new, n) == old,
    when list.last(new) is {
      Some(h) -> hash_ok(h)
      None -> False
    },
  }
}

/// Group rule for the stage being entered: earlier groups are preserved, later groups
/// stay empty, and the new group passes its own rule against what came before.
fn groups_ok(old: LotDatum, new: LotDatum, entering: Stage) -> Bool {
  when entering is {
    Processed ->
      when new.processing is {
        Some(p) -> and {
            old.processing == None,
            old.brokerage == None,
            old.sale == None,
            old.export == None,
            new.brokerage == None,
            new.sale == None,
            new.export == None,
            processing_ok(old.origin, p),
          }
        None -> False
      }
    Brokered ->
      when (old.processing, new.brokerage) is {
        (Some(p), Some(b)) -> and {
            new.processing == old.processing,
            old.brokerage == None,
            new.sale == None,
            new.export == None,
            brokerage_ok(p, b),
          }
        _ -> False
      }
    Sold ->
      when (old.brokerage, new.sale) is {
        (Some(b), Some(s)) -> and {
            new.processing == old.processing,
            new.brokerage == old.brokerage,
            old.sale == None,
            new.export == None,
            sale_ok(b, s),
          }
        _ -> False
      }
    Exported ->
      when (old.sale, new.export) is {
        (Some(s), Some(e)) -> and {
            new.processing == old.processing,
            new.brokerage == old.brokerage,
            new.sale == old.sale,
            old.export == None,
            export_ok(s, e),
          }
        _ -> False
      }
    Harvested -> False
  }
}

/// A checkpoint is valid when it moves exactly one stage forward, is signed by the right
/// role, keeps the header and origin intact, preserves every earlier group, adds exactly
/// one digest, and the new group passes the stage rules above. Exported is final.
pub fn valid_transition(
  registry: Registry,
  old: LotDatum,
  new: LotDatum,
  signatories: List<VerificationKeyHash>,
) -> Bool {
  when next_stage(old.stage) is {
    None -> False
    Some(expected) -> and {
        new.stage == expected,
        new.schema_version == old.schema_version,
        new.lot_name == old.lot_name,
        new.lot_id == old.lot_id,
        new.estate == old.estate,
        new.origin == old.origin,
        list.has(signers_for(registry, expected), new.holder),
        list.has(signatories, new.holder),
        digests_advance(old.checkpoint_digests, new.checkpoint_digests),
        groups_ok(old, new, expected),
      }
  }
}

test order_is_fixed() {
  and {
    next_stage(Harvested) == Some(Processed),
    next_stage(Brokered) == Some(Sold),
    next_stage(Exported) == None,
  }
}

test total_sale_rounds_half_up() {
  and {
    // the spec's example: 110000 g x 125000 cents/kg = 13750000 cents
    total_sale_minor(125_000, 110_000) == 13_750_000,
    // exact halves round up: 1 cent/kg x 500 g = 0.5 cent -> 1
    total_sale_minor(1, 500) == 1,
    // just under the half rounds down: 1 cent/kg x 499 g = 0.499 cent -> 0
    total_sale_minor(1, 499) == 0,
  }
}
