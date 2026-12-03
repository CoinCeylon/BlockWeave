//// One test per rule in rules.ak (schema v2). Each negative test changes exactly ONE thing
//// from a lot that passes, so a failure shows which rule fired; the positive controls are the
//// journey tests in validators/lot_tracker.ak and the ones below.

use teatrail/fixtures.{
  auction_key, broker_key, digest_1, digest_2, digest_3, estate_key,
  exporter_key, factory_key, stranger_key,
}
use teatrail/rules
use teatrail/types.{
  Brokerage, DemoManual, Export, LotDatum, Midnight, Origin, Processed,
  Processing, Sale,
}

const text_97: ByteArray =
  "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

const text_96: ByteArray =
  "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

fn go(old: LotDatum, new: LotDatum, signer: ByteArray) -> Bool {
  rules.valid_transition(fixtures.registry(), old, new, [signer])
}

fn with_processing(f: fn(Processing) -> Processing) -> LotDatum {
  expect Some(p) = fixtures.processed().processing
  LotDatum { ..fixtures.processed(), processing: Some(f(p)) }
}

fn with_brokerage(f: fn(Brokerage) -> Brokerage) -> LotDatum {
  expect Some(b) = fixtures.brokered().brokerage
  LotDatum { ..fixtures.brokered(), brokerage: Some(f(b)) }
}

fn with_sale(f: fn(Sale) -> Sale) -> LotDatum {
  expect Some(s) = fixtures.sold().sale
  LotDatum { ..fixtures.sold(), sale: Some(f(s)) }
}

fn with_export(f: fn(Export) -> Export) -> LotDatum {
  expect Some(e) = fixtures.exported().export
  LotDatum { ..fixtures.exported(), export: Some(f(e)) }
}

// ============================================================ positive controls

test control_every_stage_passes() {
  and {
    go(fixtures.harvested(), fixtures.processed(), factory_key),
    go(fixtures.processed(), fixtures.brokered(), broker_key),
    go(fixtures.brokered(), fixtures.sold(), auction_key),
    go(fixtures.sold(), fixtures.exported(), exporter_key),
  }
}

test text_at_the_96_byte_cap_is_accepted() {
  rules.origin_ok(Origin { ..fixtures.origin(), estate_name: text_96 })
}

test a_declared_sample_is_accepted() {
  // 1 kg taken as a sample: auction quantity is received minus sample
  expect Some(b) = fixtures.brokered().brokerage
  rules.brokerage_ok(
    fixtures.processing(),
    Brokerage { ..b, sample_weight_g: 1_000, auction_quantity_g: 109_000 },
  )
}

test a_midnight_sale_with_both_references_is_accepted() {
  let s = Sale {
    ..fixtures.sale(),
    source: Midnight,
    midnight_auction_id: Some("MN-AUCTION-1"),
    midnight_result_ref: Some("MN-RESULT-1"),
  }
  rules.sale_ok(fixtures.brokerage(), s)
}

test bulk_packaging_is_accepted() {
  rules.export_ok(fixtures.sale(), fixtures.bulk_export())
}

test an_odd_price_gives_an_exact_total() {
  // 1,255 cents/kg x 110,000 g = 138,050,000 / 1000 = 138,050 exactly
  let s = Sale {
    ..fixtures.sale(),
    winning_price_minor_per_kg: 1_255,
    total_sale_minor: 138_050,
  }
  rules.sale_ok(fixtures.brokerage(), s)
}

// ====================================================================== mint rules

test new_lot_ok() {
  rules.valid_new_lot(fixtures.harvested(), fixtures.harvested().lot_name)
}

test new_lot_empty_lot_id_rejected() {
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), lot_id: "" },
    fixtures.harvested().lot_name,
  )
}

test new_lot_holder_must_be_the_estate() {
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), holder: factory_key },
    fixtures.harvested().lot_name,
  )
}

test new_lot_must_start_at_harvested() {
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), stage: Processed },
    fixtures.harvested().lot_name,
  )
}

test new_lot_origin_text_over_the_cap_rejected() {
  let o = Origin { ..fixtures.origin(), estate_name: text_97 }
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), origin: o },
    fixtures.harvested().lot_name,
  )
}

test new_lot_origin_needs_a_harvest_day() {
  let o = Origin { ..fixtures.origin(), harvest_day: 0 }
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), origin: o },
    fixtures.harvested().lot_name,
  )
}

test new_lot_weight_over_the_cap_rejected() {
  let o = Origin {
    ..fixtures.origin(),
    green_leaf_weight_g: rules.max_quantity + 1,
  }
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), origin: o },
    fixtures.harvested().lot_name,
  )
}

test new_lot_short_digest_rejected() {
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), checkpoint_digests: [#"0101"] },
    fixtures.harvested().lot_name,
  )
}

test new_lot_later_groups_must_be_empty() {
  and {
    !rules.valid_new_lot(
      LotDatum {
        ..fixtures.harvested(),
        brokerage: fixtures.brokered().brokerage,
      },
      fixtures.harvested().lot_name,
    ),
    !rules.valid_new_lot(
      LotDatum { ..fixtures.harvested(), sale: fixtures.sold().sale },
      fixtures.harvested().lot_name,
    ),
    !rules.valid_new_lot(
      LotDatum { ..fixtures.harvested(), export: fixtures.exported().export },
      fixtures.harvested().lot_name,
    ),
  }
}

// ============================================================ transitions (generic)

test cannot_go_backwards() {
  !go(fixtures.processed(), fixtures.harvested(), estate_key)
}

test cannot_stay_in_the_same_stage() {
  !go(fixtures.harvested(), fixtures.harvested(), estate_key)
}

test header_cannot_change_lot_id() {
  !go(
    fixtures.harvested(),
    LotDatum { ..fixtures.processed(), lot_id: "LOT-OTHER" },
    factory_key,
  )
}

test header_cannot_change_estate() {
  !go(
    fixtures.harvested(),
    LotDatum { ..fixtures.processed(), estate: stranger_key },
    factory_key,
  )
}

test header_cannot_change_schema_version() {
  !go(
    fixtures.harvested(),
    LotDatum { ..fixtures.processed(), schema_version: 3 },
    factory_key,
  )
}

test origin_cannot_change_any_field() {
  let o1 = Origin { ..fixtures.origin(), green_leaf_weight_g: 499_999 }
  let o2 = Origin { ..fixtures.origin(), harvest_day: fixtures.harvest_day - 1 }
  let o3 = Origin { ..fixtures.origin(), intended_factory_id: "FAC-OTHER" }
  and {
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), origin: o1 },
      factory_key,
    ),
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), origin: o2 },
      factory_key,
    ),
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), origin: o3 },
      factory_key,
    ),
  }
}

test holder_must_be_a_signer_of_the_tx() {
  !rules.valid_transition(
    fixtures.registry(),
    fixtures.harvested(),
    fixtures.processed(),
    [stranger_key],
  )
}

test holder_must_be_in_the_stage_registry() {
  // the estate signs and holds the factory's step
  !go(
    fixtures.harvested(),
    LotDatum { ..fixtures.processed(), holder: estate_key },
    estate_key,
  )
}

test exactly_one_digest_is_added() {
  let none_added = LotDatum {
    ..fixtures.processed(),
    checkpoint_digests: [digest_1],
  }
  let two_added = LotDatum {
    ..fixtures.processed(),
    checkpoint_digests: [digest_1, digest_2, digest_3],
  }
  and {
    !go(fixtures.harvested(), none_added, factory_key),
    !go(fixtures.harvested(), two_added, factory_key),
  }
}

test earlier_digests_cannot_be_rewritten() {
  let rewritten = LotDatum {
    ..fixtures.processed(),
    checkpoint_digests: [digest_3, digest_2],
  }
  !go(fixtures.harvested(), rewritten, factory_key)
}

test the_new_digest_must_be_32_bytes() {
  let short = LotDatum {
    ..fixtures.processed(),
    checkpoint_digests: [digest_1, #"0202"],
  }
  !go(fixtures.harvested(), short, factory_key)
}

test cannot_fill_a_later_group_early() {
  // Processed datum that already carries a brokerage group
  let early = LotDatum {
    ..fixtures.processed(),
    brokerage: fixtures.brokered().brokerage,
  }
  !go(fixtures.harvested(), early, factory_key)
}

test cannot_skip_the_processing_group() {
  let skipped = LotDatum { ..fixtures.brokered(), processing: None }
  !go(fixtures.processed(), skipped, broker_key)
}

test earlier_groups_are_preserved() {
  // the grade (a processing field) cannot change at any later step
  let regraded = with_processing(fn(p) { Processing { ..p, tea_grade: "OP" } }).processing
  and {
    !go(
      fixtures.processed(),
      LotDatum { ..fixtures.brokered(), processing: regraded },
      broker_key,
    ),
    !go(
      fixtures.brokered(),
      LotDatum { ..fixtures.sold(), processing: regraded },
      auction_key,
    ),
    !go(
      fixtures.sold(),
      LotDatum { ..fixtures.exported(), brokerage: None },
      exporter_key,
    ),
    !go(
      fixtures.sold(),
      LotDatum { ..fixtures.exported(), sale: None },
      exporter_key,
    ),
  }
}

test exported_is_final() {
  !go(fixtures.exported(), fixtures.exported(), exporter_key)
}

test every_stage_needs_its_own_role() {
  and {
    !go(fixtures.harvested(), fixtures.processed(), broker_key),
    !go(fixtures.processed(), fixtures.brokered(), factory_key),
    !go(fixtures.brokered(), fixtures.sold(), exporter_key),
    !go(fixtures.sold(), fixtures.exported(), auction_key),
  }
}

// ================================================================ Processed rules

test grade_must_be_present() {
  !go(
    fixtures.harvested(),
    with_processing(fn(p) { Processing { ..p, tea_grade: "" } }),
    factory_key,
  )
}

test factory_must_receive_what_the_estate_declared() {
  and {
    !go(
      fixtures.harvested(),
      with_processing(
        fn(p) { Processing { ..p, received_green_leaf_weight_g: 499_999 } },
      ),
      factory_key,
    ),
    !go(
      fixtures.harvested(),
      with_processing(
        fn(p) { Processing { ..p, received_green_leaf_weight_g: 500_001 } },
      ),
      factory_key,
    ),
  }
}

test made_tea_cannot_exceed_accepted_leaf() {
  // 100 kg rejected, so only 400 kg of leaf is accepted: 400,001 g of tea is too much
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) {
        Processing {
          ..p,
          rejected_leaf_weight_g: 100_000,
          made_tea_weight_g: 400_001,
          dispatch_net_weight_g: 400_001,
        }
      },
    ),
    factory_key,
  )
}

test made_tea_exactly_at_accepted_leaf_is_allowed() {
  go(
    fixtures.harvested(),
    with_processing(
      fn(p) {
        Processing {
          ..p,
          rejected_leaf_weight_g: 100_000,
          made_tea_weight_g: 400_000,
          dispatch_net_weight_g: 400_000,
        }
      },
    ),
    factory_key,
  )
}

test rejected_leaf_cannot_exceed_received() {
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) { Processing { ..p, rejected_leaf_weight_g: 500_001 } },
    ),
    factory_key,
  )
}

test negative_rejected_leaf_rejected() {
  !go(
    fixtures.harvested(),
    with_processing(fn(p) { Processing { ..p, rejected_leaf_weight_g: -1 } }),
    factory_key,
  )
}

test made_tea_must_be_positive() {
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) {
        Processing { ..p, made_tea_weight_g: 0, dispatch_net_weight_g: 0 }
      },
    ),
    factory_key,
  )
}

test dispatch_must_equal_made_tea() {
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) { Processing { ..p, dispatch_net_weight_g: 109_999 } },
    ),
    factory_key,
  )
}

test leaf_cannot_be_received_before_harvest() {
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) { Processing { ..p, leaf_received_day: fixtures.harvest_day - 1 } },
    ),
    factory_key,
  )
}

test manufacture_cannot_precede_receipt() {
  !go(
    fixtures.harvested(),
    with_processing(
      fn(p) { Processing { ..p, manufacturing_day: fixtures.harvest_day - 1 } },
    ),
    factory_key,
  )
}

test processing_needs_at_least_one_package() {
  !go(
    fixtures.harvested(),
    with_processing(fn(p) { Processing { ..p, package_count: 0 } }),
    factory_key,
  )
}

test processing_text_is_bounded_and_not_empty() {
  and {
    !go(
      fixtures.harvested(),
      with_processing(fn(p) { Processing { ..p, selling_mark: text_97 } }),
      factory_key,
    ),
    !go(
      fixtures.harvested(),
      with_processing(fn(p) { Processing { ..p, factory_invoice_no: "" } }),
      factory_key,
    ),
  }
}

// ================================================================ Brokered rules

test broker_must_receive_what_was_dispatched() {
  !go(
    fixtures.processed(),
    with_brokerage(
      fn(b) {
        Brokerage {
          ..b,
          received_weight_g: 109_000,
          auction_quantity_g: 109_000,
        }
      },
    ),
    broker_key,
  )
}

test broker_must_receive_the_same_package_count() {
  !go(
    fixtures.processed(),
    with_brokerage(fn(b) { Brokerage { ..b, received_package_count: 9 } }),
    broker_key,
  )
}

test auction_quantity_is_received_minus_sample() {
  and {
    // claims to list more than is left
    !go(
      fixtures.processed(),
      with_brokerage(fn(b) { Brokerage { ..b, sample_weight_g: 1_000 } }),
      broker_key,
    ),
    // hides the sample (lists less than is left)
    !go(
      fixtures.processed(),
      with_brokerage(
        fn(b) {
          Brokerage { ..b, sample_weight_g: 1_000, auction_quantity_g: 108_000 }
        },
      ),
      broker_key,
    ),
  }
}

test sample_cannot_take_all_the_stock() {
  !go(
    fixtures.processed(),
    with_brokerage(
      fn(b) {
        Brokerage { ..b, sample_weight_g: 110_000, auction_quantity_g: 0 }
      },
    ),
    broker_key,
  )
}

test negative_sample_rejected() {
  !go(
    fixtures.processed(),
    with_brokerage(
      fn(b) {
        Brokerage { ..b, sample_weight_g: -1, auction_quantity_g: 110_001 }
      },
    ),
    broker_key,
  )
}

test broker_receipt_cannot_precede_manufacture() {
  !go(
    fixtures.processed(),
    with_brokerage(
      fn(b) { Brokerage { ..b, received_day: fixtures.harvest_day } },
    ),
    broker_key,
  )
}

test auction_cannot_be_scheduled_before_receipt() {
  !go(
    fixtures.processed(),
    with_brokerage(
      fn(b) { Brokerage { ..b, scheduled_auction_day: b.received_day - 1 } },
    ),
    broker_key,
  )
}

test brokerage_text_is_bounded_and_not_empty() {
  and {
    !go(
      fixtures.processed(),
      with_brokerage(fn(b) { Brokerage { ..b, auction_lot_no: "" } }),
      broker_key,
    ),
    !go(
      fixtures.processed(),
      with_brokerage(fn(b) { Brokerage { ..b, broker_code: text_97 } }),
      broker_key,
    ),
  }
}

// ==================================================================== Sold rules

test price_must_be_positive() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale { ..s, winning_price_minor_per_kg: 0, total_sale_minor: 0 }
        },
      ),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale {
            ..s,
            winning_price_minor_per_kg: -125_000,
            total_sale_minor: -13_750_000,
          }
        },
      ),
      auction_key,
    ),
  }
}

test the_whole_listed_lot_is_sold() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale { ..s, sold_quantity_g: 109_999, total_sale_minor: 13_749_875 }
        },
      ),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale { ..s, sold_quantity_g: 110_001, total_sale_minor: 13_750_125 }
        },
      ),
      auction_key,
    ),
  }
}

test total_must_match_price_times_quantity() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, total_sale_minor: 13_750_001 } }),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, total_sale_minor: 0 } }),
      auction_key,
    ),
  }
}

test a_demo_manual_sale_cannot_carry_midnight_references() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale {
            ..s,
            source: DemoManual,
            midnight_auction_id: Some("MN-AUCTION-1"),
          }
        },
      ),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale {
            ..s,
            source: DemoManual,
            midnight_result_ref: Some("MN-RESULT-1"),
          }
        },
      ),
      auction_key,
    ),
  }
}

test a_midnight_sale_needs_both_references() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, source: Midnight } }),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale {
            ..s,
            source: Midnight,
            midnight_auction_id: Some("MN-AUCTION-1"),
          }
        },
      ),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(
        fn(s) {
          Sale {
            ..s,
            source: Midnight,
            midnight_auction_id: Some("MN-AUCTION-1"),
            midnight_result_ref: Some(""),
          }
        },
      ),
      auction_key,
    ),
  }
}

test sale_needs_a_winner_an_attempt_id_and_a_finalised_time() {
  and {
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, winner_id: "" } }),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, finalized_at_ms: 0 } }),
      auction_key,
    ),
    !go(
      fixtures.brokered(),
      with_sale(fn(s) { Sale { ..s, sale_attempt_id: "" } }),
      auction_key,
    ),
  }
}

test sale_cannot_appear_before_sold() {
  and {
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), sale: fixtures.sold().sale },
      factory_key,
    ),
    !go(
      fixtures.processed(),
      LotDatum { ..fixtures.brokered(), sale: fixtures.sold().sale },
      broker_key,
    ),
  }
}

// ================================================================= Exported rules

test exporter_must_receive_what_was_sold() {
  !go(
    fixtures.sold(),
    with_export(
      fn(e) {
        Export { ..e, received_weight_g: 109_000, exported_weight_g: 109_000 }
      },
    ),
    exporter_key,
  )
}

test exported_weight_must_equal_received() {
  !go(
    fixtures.sold(),
    with_export(fn(e) { Export { ..e, exported_weight_g: 109_999 } }),
    exporter_key,
  )
}

test export_cannot_be_received_before_the_auction_closed() {
  !go(
    fixtures.sold(),
    with_export(
      fn(e) { Export { ..e, received_day: fixtures.finalized_day - 1 } },
    ),
    exporter_key,
  )
}

test shipment_cannot_precede_receipt() {
  !go(
    fixtures.sold(),
    with_export(fn(e) { Export { ..e, shipment_day: e.received_day - 1 } }),
    exporter_key,
  )
}

test destination_is_a_two_letter_country_code() {
  and {
    !go(
      fixtures.sold(),
      with_export(fn(e) { Export { ..e, destination_country: "DEU" } }),
      exporter_key,
    ),
    !go(
      fixtures.sold(),
      with_export(fn(e) { Export { ..e, destination_country: "D" } }),
      exporter_key,
    ),
  }
}

test all_three_commitments_must_be_32_bytes() {
  and {
    !go(
      fixtures.sold(),
      with_export(fn(e) { Export { ..e, shipment_commitment: #"c3c3" } }),
      exporter_key,
    ),
    !go(
      fixtures.sold(),
      with_export(fn(e) { Export { ..e, authorization_commitment: #"" } }),
      exporter_key,
    ),
    !go(
      fixtures.sold(),
      with_export(fn(e) { Export { ..e, cusdec_commitment: #"c3c3" } }),
      exporter_key,
    ),
  }
}

test export_batch_number_is_required() {
  !go(
    fixtures.sold(),
    with_export(fn(e) { Export { ..e, final_product_batch_no: "" } }),
    exporter_key,
  )
}

// ============================================== defence in depth (found by mutation testing)
// Each test below is aimed at one rule that no earlier test exercised. An "old" state with a
// group from the future cannot arise from valid transitions, but the validator re-checks it.

test processing_needs_a_valid_origin_weight() {
  let o = Origin { ..fixtures.origin(), green_leaf_weight_g: 0 }
  !rules.processing_ok(
    o,
    Processing {
      ..fixtures.processing(),
      received_green_leaf_weight_g: 0,
      made_tea_weight_g: 0,
      dispatch_net_weight_g: 0,
    },
  )
}

test the_lot_name_must_match_the_one_derived_from_the_seed() {
  !rules.valid_new_lot(
    LotDatum { ..fixtures.harvested(), lot_name: #"00" },
    fixtures.harvested().lot_name,
  )
}

test an_old_state_with_a_group_from_the_future_is_refused() {
  let h = fixtures.harvested()
  and {
    // entering Processed
    !go(
      LotDatum { ..h, processing: Some(fixtures.processing()) },
      fixtures.processed(),
      factory_key,
    ),
    !go(
      LotDatum { ..h, brokerage: fixtures.brokered().brokerage },
      fixtures.processed(),
      factory_key,
    ),
    !go(
      LotDatum { ..h, sale: fixtures.sold().sale },
      fixtures.processed(),
      factory_key,
    ),
    !go(
      LotDatum { ..h, export: fixtures.exported().export },
      fixtures.processed(),
      factory_key,
    ),
    // entering Brokered
    !go(
      LotDatum {
        ..fixtures.processed(),
        brokerage: fixtures.brokered().brokerage,
      },
      fixtures.brokered(),
      broker_key,
    ),
    // entering Sold
    !go(
      LotDatum { ..fixtures.brokered(), sale: fixtures.sold().sale },
      fixtures.sold(),
      auction_key,
    ),
    // entering Exported
    !go(
      LotDatum { ..fixtures.sold(), export: fixtures.exported().export },
      fixtures.exported(),
      exporter_key,
    ),
  }
}

test the_export_group_cannot_appear_before_exported() {
  let e = fixtures.exported().export
  and {
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), export: e },
      factory_key,
    ),
    !go(
      fixtures.processed(),
      LotDatum { ..fixtures.brokered(), export: e },
      broker_key,
    ),
    !go(
      fixtures.brokered(),
      LotDatum { ..fixtures.sold(), export: e },
      auction_key,
    ),
  }
}

test the_brokerage_group_cannot_change_at_sold() {
  let other = with_brokerage(fn(b) { Brokerage { ..b, broker_code: "XYZ" } }).brokerage
  !go(
    fixtures.brokered(),
    LotDatum { ..fixtures.sold(), brokerage: other },
    auction_key,
  )
}

test the_processing_group_cannot_change_at_exported() {
  let regraded = with_processing(fn(p) { Processing { ..p, tea_grade: "OP" } }).processing
  !go(
    fixtures.sold(),
    LotDatum { ..fixtures.exported(), processing: regraded },
    exporter_key,
  )
}

test the_new_stage_must_be_exactly_the_next_one() {
  and {
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), stage: fixtures.sold().stage },
      factory_key,
    ),
    !go(
      fixtures.harvested(),
      LotDatum { ..fixtures.processed(), stage: fixtures.harvested().stage },
      factory_key,
    ),
  }
}

test the_lot_name_cannot_change_at_a_checkpoint() {
  !go(
    fixtures.harvested(),
    LotDatum { ..fixtures.processed(), lot_name: #"00" },
    factory_key,
  )
}

test a_midnight_sale_and_a_bulk_export_pass_the_whole_validator_rules() {
  and {
    go(fixtures.brokered(), fixtures.midnight_sold(), auction_key),
    go(fixtures.midnight_sold(), fixtures.bulk_exported(), exporter_key),
  }
}
