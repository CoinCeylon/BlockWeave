//// Test fixtures for schema v2: a coherent lot at every stage. The numbers follow the
//// spec's example (500 kg leaf, 110 kg made tea, LKR 1,250/kg, total LKR 137,500).
//// Only used by tests; nothing here is part of a deployed script.

use aiken/collection/list
use teatrail/types.{
  Brokerage, Brokered, Bulk, DemoManual, Export, Exported, Harvested, LotDatum,
  Midnight, Origin, Processed, Processing, Registry, RetailPackets, Sale, Sold,
}

pub const estate_key: ByteArray =
  #"e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"

pub const factory_key: ByteArray =
  #"fafafafafafafafafafafafafafafafafafafafafafafafafafafafa"

pub const broker_key: ByteArray =
  #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

pub const auction_key: ByteArray =
  #"a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0"

pub const exporter_key: ByteArray =
  #"e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0"

pub const stranger_key: ByteArray =
  #"99999999999999999999999999999999999999999999999999999999"

pub fn registry() -> Registry {
  Registry {
    estates: [estate_key],
    factories: [factory_key],
    brokers: [broker_key],
    auctioneers: [auction_key],
    exporters: [exporter_key],
  }
}

/// 32-byte digests, one per stage.
pub const digest_1: ByteArray =
  #"0101010101010101010101010101010101010101010101010101010101010101"

pub const digest_2: ByteArray =
  #"0202020202020202020202020202020202020202020202020202020202020202"

pub const digest_3: ByteArray =
  #"0303030303030303030303030303030303030303030303030303030303030303"

pub const digest_4: ByteArray =
  #"0404040404040404040404040404040404040404040404040404040404040404"

pub const digest_5: ByteArray =
  #"0505050505050505050505050505050505050505050505050505050505050505"

pub const commitment: ByteArray =
  #"c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3"

// Day numbers (days since 1970-01-01), increasing along the journey.
pub const harvest_day: Int = 20_782

pub const finalized_day: Int = 20_787

pub fn origin() -> Origin {
  Origin {
    estate_id: "EST-DEMO-001",
    estate_name: "Highland Estate (Demo)",
    tea_land_registration_no: "TLRS-DEMO-001",
    tea_region: "Nuwara Eliya",
    harvest_batch_no: "HB-2026-001",
    harvest_day,
    green_leaf_weight_g: 500_000,
    intended_factory_id: "FAC-DEMO-001",
  }
}

pub fn processing() -> Processing {
  Processing {
    factory_id: "FAC-DEMO-001",
    factory_registration_no: "MF-DEMO-001",
    leaf_received_day: harvest_day,
    received_green_leaf_weight_g: 500_000,
    rejected_leaf_weight_g: 0,
    manufacturing_batch_no: "MB-2026-001",
    manufacturing_day: harvest_day + 1,
    tea_type: "Black tea",
    manufacturing_method: "Orthodox",
    tea_grade: "BOP",
    made_tea_weight_g: 110_000,
    factory_invoice_no: "INV-2026-001",
    selling_mark: "HIGHLAND DEMO",
    package_count: 10,
    dispatch_net_weight_g: 110_000,
  }
}

pub fn brokerage() -> Brokerage {
  Brokerage {
    broker_id: "BRO-DEMO-001",
    broker_registration_no: "BR-DEMO-001",
    broker_code: "DTB",
    received_day: harvest_day + 3,
    received_weight_g: 110_000,
    received_package_count: 10,
    sample_weight_g: 0,
    auction_sale_no: "SALE-DEMO-001",
    auction_lot_no: "LOT-0251",
    auction_quantity_g: 110_000,
    scheduled_auction_day: harvest_day + 5,
  }
}

/// A demo-manual sale: no Midnight ids.
pub fn sale() -> Sale {
  Sale {
    auctioneer_id: "AUC-DEMO-001",
    sale_attempt_id: "ATTEMPT-DEMO-001",
    source: DemoManual,
    midnight_auction_id: None,
    midnight_result_ref: None,
    winner_id: "EXP-DEMO-001",
    winning_price_minor_per_kg: 125_000,
    sold_quantity_g: 110_000,
    total_sale_minor: 13_750_000,
    finalized_at_ms: finalized_day * 86_400_000 + 36_000_000,
    sale_confirmation_no: "SC-001",
  }
}

pub fn export() -> Export {
  Export {
    exporter_id: "EXP-DEMO-001",
    exporter_registration_no: "EXP-DEMO-001",
    received_day: finalized_day + 2,
    received_weight_g: 110_000,
    final_product_batch_no: "FP-001",
    packaging_type: RetailPackets,
    destination_country: "DE",
    exported_weight_g: 110_000,
    shipment_day: finalized_day + 3,
    shipment_commitment: commitment,
    authorization_commitment: commitment,
    cusdec_commitment: commitment,
  }
}

pub fn harvested() -> LotDatum {
  LotDatum {
    schema_version: 2,
    lot_name: #"2a43923f8b3f6029267ab794cbecbc510b6f862c80ce3bbb7f81085fbca0ad7f",
    lot_id: "LOT-2026-0001",
    estate: estate_key,
    stage: Harvested,
    holder: estate_key,
    origin: origin(),
    processing: None,
    brokerage: None,
    sale: None,
    export: None,
    checkpoint_digests: [digest_1],
  }
}

pub fn processed() -> LotDatum {
  LotDatum {
    ..harvested(),
    stage: Processed,
    holder: factory_key,
    processing: Some(processing()),
    checkpoint_digests: [digest_1, digest_2],
  }
}

pub fn brokered() -> LotDatum {
  LotDatum {
    ..processed(),
    stage: Brokered,
    holder: broker_key,
    brokerage: Some(brokerage()),
    checkpoint_digests: [digest_1, digest_2, digest_3],
  }
}

pub fn sold() -> LotDatum {
  LotDatum {
    ..brokered(),
    stage: Sold,
    holder: auction_key,
    sale: Some(sale()),
    checkpoint_digests: [digest_1, digest_2, digest_3, digest_4],
  }
}

pub fn exported() -> LotDatum {
  LotDatum {
    ..sold(),
    stage: Exported,
    holder: exporter_key,
    export: Some(export()),
    checkpoint_digests: list.concat(sold().checkpoint_digests, [digest_5]),
  }
}

/// A packaging type other than the default, to prove the enum round-trips in tests.
pub fn bulk_export() -> Export {
  Export { ..export(), packaging_type: Bulk }
}

/// Sold with a Midnight result (both references present).
pub fn midnight_sold() -> LotDatum {
  LotDatum {
    ..sold(),
    sale: Some(
      Sale {
        ..sale(),
        source: Midnight,
        midnight_auction_id: Some("MN-AUCTION-1"),
        midnight_result_ref: Some("MN-RESULT-1"),
      },
    ),
  }
}

/// Exported after a Midnight sale, with bulk packaging.
pub fn bulk_exported() -> LotDatum {
  LotDatum {
    ..exported(),
    sale: midnight_sold().sale,
    export: Some(bulk_export()),
  }
}
