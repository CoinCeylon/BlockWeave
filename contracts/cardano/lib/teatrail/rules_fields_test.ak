//// Field-by-field text rules (schema v2): every text field must be present (not empty) and at
//// most 96 bytes. One test per group, each trying every text field of that group both empty and
//// over the cap. The control is that the unmodified fixture passes the same group rule.

use aiken/collection/list
use teatrail/fixtures
use teatrail/rules
use teatrail/types.{Brokerage, Export, Origin, Processing, Sale}

const text_97: ByteArray =
  "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

test origin_text_fields_are_required_and_bounded() {
  let o = fixtures.origin()
  and {
    rules.origin_ok(o),
    list.all(
      [
        Origin { ..o, estate_id: "" },
        Origin { ..o, estate_id: text_97 },
        Origin { ..o, estate_name: "" },
        Origin { ..o, estate_name: text_97 },
        Origin { ..o, tea_land_registration_no: "" },
        Origin { ..o, tea_land_registration_no: text_97 },
        Origin { ..o, tea_region: "" },
        Origin { ..o, tea_region: text_97 },
        Origin { ..o, harvest_batch_no: "" },
        Origin { ..o, harvest_batch_no: text_97 },
        Origin { ..o, intended_factory_id: "" },
        Origin { ..o, intended_factory_id: text_97 },
      ],
      fn(x) { !rules.origin_ok(x) },
    ),
  }
}

test processing_text_fields_are_required_and_bounded() {
  let p = fixtures.processing()
  and {
    rules.processing_ok(fixtures.origin(), p),
    list.all(
      [
        Processing { ..p, factory_id: "" },
        Processing { ..p, factory_id: text_97 },
        Processing { ..p, factory_registration_no: "" },
        Processing { ..p, factory_registration_no: text_97 },
        Processing { ..p, manufacturing_batch_no: "" },
        Processing { ..p, manufacturing_batch_no: text_97 },
        Processing { ..p, tea_type: "" },
        Processing { ..p, tea_type: text_97 },
        Processing { ..p, manufacturing_method: "" },
        Processing { ..p, manufacturing_method: text_97 },
        Processing { ..p, tea_grade: "" },
        Processing { ..p, tea_grade: text_97 },
        Processing { ..p, factory_invoice_no: "" },
        Processing { ..p, factory_invoice_no: text_97 },
        Processing { ..p, selling_mark: "" },
        Processing { ..p, selling_mark: text_97 },
      ],
      fn(x) { !rules.processing_ok(fixtures.origin(), x) },
    ),
  }
}

test brokerage_text_fields_are_required_and_bounded() {
  let b = fixtures.brokerage()
  and {
    rules.brokerage_ok(fixtures.processing(), b),
    list.all(
      [
        Brokerage { ..b, broker_id: "" },
        Brokerage { ..b, broker_id: text_97 },
        Brokerage { ..b, broker_registration_no: "" },
        Brokerage { ..b, broker_registration_no: text_97 },
        Brokerage { ..b, broker_code: "" },
        Brokerage { ..b, broker_code: text_97 },
        Brokerage { ..b, auction_sale_no: "" },
        Brokerage { ..b, auction_sale_no: text_97 },
        Brokerage { ..b, auction_lot_no: "" },
        Brokerage { ..b, auction_lot_no: text_97 },
      ],
      fn(x) { !rules.brokerage_ok(fixtures.processing(), x) },
    ),
  }
}

test sale_text_fields_are_required_and_bounded() {
  let s = fixtures.sale()
  and {
    rules.sale_ok(fixtures.brokerage(), s),
    list.all(
      [
        Sale { ..s, auctioneer_id: "" },
        Sale { ..s, auctioneer_id: text_97 },
        Sale { ..s, sale_attempt_id: "" },
        Sale { ..s, sale_attempt_id: text_97 },
        Sale { ..s, winner_id: "" },
        Sale { ..s, winner_id: text_97 },
        Sale { ..s, sale_confirmation_no: "" },
        Sale { ..s, sale_confirmation_no: text_97 },
      ],
      fn(x) { !rules.sale_ok(fixtures.brokerage(), x) },
    ),
  }
}

test export_text_fields_are_required_and_bounded() {
  let e = fixtures.export()
  and {
    rules.export_ok(fixtures.sale(), e),
    list.all(
      [
        Export { ..e, exporter_id: "" },
        Export { ..e, exporter_id: text_97 },
        Export { ..e, exporter_registration_no: "" },
        Export { ..e, exporter_registration_no: text_97 },
        Export { ..e, final_product_batch_no: "" },
        Export { ..e, final_product_batch_no: text_97 },
      ],
      fn(x) { !rules.export_ok(fixtures.sale(), x) },
    ),
  }
}

test quantities_above_the_cap_are_rejected() {
  let cap = rules.max_quantity + 1
  and {
    !rules.sale_ok(
      fixtures.brokerage(),
      Sale { ..fixtures.sale(), winning_price_minor_per_kg: cap },
    ),
    !rules.processing_ok(
      Origin { ..fixtures.origin(), green_leaf_weight_g: cap },
      Processing {
        ..fixtures.processing(),
        received_green_leaf_weight_g: cap,
        made_tea_weight_g: cap,
        dispatch_net_weight_g: cap,
      },
    ),
  }
}
