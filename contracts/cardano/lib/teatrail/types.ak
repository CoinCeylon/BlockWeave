//// Shared on-chain types for TeaTrail, SCHEMA v2 (branch a/schema-v2).
////
//// Source: TeaTrail-Full-Schema.md, section 6 (compact cumulative core). v2 is a
//// DIFFERENT SCRIPT from v1: a changed datum changes the policy id and the script
//// address, so v1 lots stay on the v1 deployment and are never reinterpreted.
////
//// Units (spec section 4): weights are whole GRAMS; dates are UTC day numbers
//// (days since 1970-01-01); timestamps are epoch MILLISECONDS; money is LKR in
//// minor units (CENTS) per kg; hashes are SHA-256 (32 bytes). Text is UTF-8 bytes,
//// at most 96 bytes (checked in rules.ak). Country LK, currency LKR and "per kg"
//// are implicit constants of schema v2.
////
//// KEEP IN SYNC with app/src/lib/types.ts and app/src/lib/cardano/codecs.ts.
//// Constructor order below is part of the on-chain encoding: do not reorder.

use aiken/crypto.{VerificationKeyHash}
use cardano/transaction.{OutputReference}

/// The journey of a tea lot, in the only order the contract allows.
pub type Stage {
  Harvested
  Processed
  Brokered
  Sold
  Exported
}

/// Where a sale came from. A demo-manual sale carries NO Midnight ids (rules.ak).
pub type SaleSource {
  Midnight
  DemoManual
}

pub type PackagingType {
  RetailPackets
  Bulk
}

/// Stage 1, written by the estate at mint and frozen forever.
pub type Origin {
  estate_id: ByteArray,
  estate_name: ByteArray,
  tea_land_registration_no: ByteArray,
  tea_region: ByteArray,
  harvest_batch_no: ByteArray,
  harvest_day: Int,
  green_leaf_weight_g: Int,
  intended_factory_id: ByteArray,
}

/// Stage 2, added by the factory. `tea_grade` is set here and never changes.
pub type Processing {
  factory_id: ByteArray,
  factory_registration_no: ByteArray,
  leaf_received_day: Int,
  received_green_leaf_weight_g: Int,
  rejected_leaf_weight_g: Int,
  manufacturing_batch_no: ByteArray,
  manufacturing_day: Int,
  tea_type: ByteArray,
  manufacturing_method: ByteArray,
  tea_grade: ByteArray,
  made_tea_weight_g: Int,
  factory_invoice_no: ByteArray,
  selling_mark: ByteArray,
  package_count: Int,
  dispatch_net_weight_g: Int,
}

/// Stage 3, added by the broker.
pub type Brokerage {
  broker_id: ByteArray,
  broker_registration_no: ByteArray,
  broker_code: ByteArray,
  received_day: Int,
  received_weight_g: Int,
  received_package_count: Int,
  sample_weight_g: Int,
  auction_sale_no: ByteArray,
  auction_lot_no: ByteArray,
  auction_quantity_g: Int,
  scheduled_auction_day: Int,
}

/// Stage 4, added by the auctioneer. Replaces the v1 `Sale`.
pub type Sale {
  auctioneer_id: ByteArray,
  sale_attempt_id: ByteArray,
  source: SaleSource,
  midnight_auction_id: Option<ByteArray>,
  midnight_result_ref: Option<ByteArray>,
  winner_id: ByteArray,
  winning_price_minor_per_kg: Int,
  sold_quantity_g: Int,
  total_sale_minor: Int,
  finalized_at_ms: Int,
  sale_confirmation_no: ByteArray,
}

/// Stage 5, added by the exporter. The three commitments are SHA-256 digests of
/// approved reference / evidence bytes (never the plaintext).
pub type Export {
  exporter_id: ByteArray,
  exporter_registration_no: ByteArray,
  received_day: Int,
  received_weight_g: Int,
  final_product_batch_no: ByteArray,
  packaging_type: PackagingType,
  destination_country: ByteArray,
  exported_weight_g: Int,
  shipment_day: Int,
  shipment_commitment: ByteArray,
  authorization_commitment: ByteArray,
  cusdec_commitment: ByteArray,
}

/// Inline datum carried by every lot passport UTxO. Groups after `origin` are
/// None until their stage; every earlier group and digest is preserved.
pub type LotDatum {
  schema_version: Int,
  lot_name: ByteArray,
  lot_id: ByteArray,
  estate: VerificationKeyHash,
  stage: Stage,
  /// The accountable signer of the latest checkpoint (not custody or ownership).
  holder: VerificationKeyHash,
  origin: Origin,
  processing: Option<Processing>,
  brokerage: Option<Brokerage>,
  sale: Option<Sale>,
  export: Option<Export>,
  /// One SHA-256 of the canonical public checkpoint envelope per confirmed stage.
  checkpoint_digests: List<ByteArray>,
}

/// Who is allowed to sign each stage. Applied as a script parameter.
/// Hackathon simplification: changing the list means redeploying. Production
/// version would read this from a reference-input "registry" NFT instead.
pub type Registry {
  estates: List<VerificationKeyHash>,
  factories: List<VerificationKeyHash>,
  brokers: List<VerificationKeyHash>,
  auctioneers: List<VerificationKeyHash>,
  exporters: List<VerificationKeyHash>,
}

pub type MintAction {
  /// Create a new lot passport. `seed` must be spent in the same tx;
  /// its hash becomes the NFT name, so every lot name is unique.
  CreateLot { seed: OutputReference }
}

pub type SpendAction {
  /// Move the lot to the next stage.
  Advance
}
