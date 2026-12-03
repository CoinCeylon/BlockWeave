//// LotTracker (schema v2): one multi-purpose validator.
////   mint  -> creates a lot passport NFT (policy id == this script's hash)
////   spend -> advances the lot to its next checkpoint
//// Because both handlers share one script, the NFT policy id and the script
//// address are the same hash, so there is no circular parameter problem.
////
//// v2 is a different script from v1 (different datum => different hash).

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use teatrail/fixtures
use teatrail/rules
use teatrail/types.{
  Advance, CreateLot, LotDatum, MintAction, Registry, SpendAction,
}

/// NFT name for a lot = blake2b_256(cbor(seed utxo)). Off-chain code must use
/// the same formula (see app/src/lib/cardano/lotName.ts).
pub fn lot_name_from_seed(seed: OutputReference) -> ByteArray {
  blake2b_256(cbor.serialise(seed))
}

validator lot_tracker(registry: Registry) {
  mint(redeemer: MintAction, policy_id: PolicyId, self: Transaction) {
    let CreateLot { seed } = redeemer
    let Transaction { inputs, outputs, mint, extra_signatories, .. } = self
    let lot_name = lot_name_from_seed(seed)

    // 1. Seed UTxO is consumed -> lot name can never be reused.
    expect list.any(inputs, fn(i) { i.output_reference == seed })

    // 2. Exactly one token minted under this policy: quantity 1, correct name.
    expect [Pair(name, qty)] = dict.to_pairs(assets.tokens(mint, policy_id))
    expect name == lot_name && qty == 1

    // 3. The NFT is locked at this script with a fresh "Harvested" datum.
    expect [out] = list.filter(
      outputs,
      fn(o) { assets.quantity_of(o.value, policy_id, lot_name) == 1 },
    )
    expect out.address.payment_credential == Script(policy_id)
    expect InlineDatum(raw) = out.datum
    expect datum: LotDatum = raw

    // 4. Only an approved estate, signing the tx, can create a lot, and the
    //    datum must be a well-formed fresh passport (rules.valid_new_lot).
    and {
      rules.valid_new_lot(datum, lot_name),
      list.has(registry.estates, datum.estate),
      list.has(extra_signatories, datum.estate),
    }
  }

  spend(
    datum: Option<LotDatum>,
    _redeemer: SpendAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(old) = datum
    let Transaction { inputs, outputs, mint, extra_signatories, .. } = self
    expect Some(own_input) = find_input(inputs, own_ref)
    let own_address = own_input.output.address
    expect Script(own_hash) = own_address.payment_credential

    // One lot per tx (blocks double-satisfaction tricks).
    expect
      list.count(
        inputs,
        fn(i) { i.output.address.payment_credential == Script(own_hash) },
      ) == 1

    // The input really is this lot's passport, and nothing is minted/burned.
    expect
      assets.quantity_of(own_input.output.value, own_hash, old.lot_name) == 1
    expect dict.is_empty(assets.tokens(mint, own_hash))

    // Exactly one continuing output at the same address, still holding the NFT.
    expect [out] = list.filter(outputs, fn(o) { o.address == own_address })
    expect assets.quantity_of(out.value, own_hash, old.lot_name) == 1
    expect InlineDatum(raw) = out.datum
    expect new: LotDatum = raw

    rules.valid_transition(registry, old, new, extra_signatories)
  }

  else(_) {
    fail
  }
}

// ======================================================================
// Tests — run with `aiken check`. The business rules are tested one by one
// in rules_test.ak; these tests drive the real validator handlers with
// whole transactions.
// ======================================================================

const script_hash: ByteArray =
  #"00000000000000000000000000000000000000000000000000000001"

fn seed_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed",
    output_index: 0,
  }
}

fn script_address() -> Address {
  Address { payment_credential: Script(script_hash), stake_credential: None }
}

fn passport_output(d: LotDatum) -> Output {
  Output {
    address: script_address(),
    value: assets.from_asset(script_hash, d.lot_name, 1)
      |> assets.merge(assets.from_lovelace(2_000_000)),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn lot_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"10710710710710710710710710710710710710710710710710710710710710ff",
    output_index: 0,
  }
}

/// Build a checkpoint tx: spend `old` passport, recreate it with `new`.
fn advance_tx(old: LotDatum, new: LotDatum, signer: ByteArray) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input { output_reference: lot_ref(), output: passport_output(old) },
    ],
    outputs: [passport_output(new)],
    extra_signatories: [signer],
  }
}

fn run_advance(old: LotDatum, new: LotDatum, signer: ByteArray) -> Bool {
  lot_tracker.spend(
    fixtures.registry(),
    Some(old),
    Advance,
    lot_ref(),
    advance_tx(old, new, signer),
  )
}

fn mint_tx(d: LotDatum, signer: ByteArray) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: seed_ref(),
        output: Output {
          address: Address {
            payment_credential: address.VerificationKey(signer),
            stake_credential: None,
          },
          value: assets.from_lovelace(10_000_000),
          datum: transaction.NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [passport_output(d)],
    mint: assets.from_asset(script_hash, d.lot_name, 1),
    extra_signatories: [signer],
  }
}

fn run_mint(d: LotDatum, signer: ByteArray) -> Bool {
  lot_tracker.mint(
    fixtures.registry(),
    CreateLot { seed: seed_ref() },
    script_hash,
    mint_tx(d, signer),
  )
}

// ---- off-chain parity -------------------------------------------------

/// Pins the NFT-name formula to the value that app/src/lib/cardano/lotName.ts
/// computes for the same seed. If either side changes its CBOR encoding,
/// this fails, because off-chain code would mint under the wrong name.
test lot_name_matches_offchain_fixture() {
  lot_name_from_seed(seed_ref()) == #"2a43923f8b3f6029267ab794cbecbc510b6f862c80ce3bbb7f81085fbca0ad7f"
}

/// The fixtures use that same name, so mint tests exercise the real formula.
test fixtures_use_the_pinned_lot_name() {
  fixtures.harvested().lot_name == lot_name_from_seed(seed_ref())
}

// ---- mint -------------------------------------------------------------

test estate_can_create_lot() {
  run_mint(fixtures.harvested(), fixtures.estate_key)
}

test stranger_cannot_create_lot() fail {
  let d = LotDatum {
    ..fixtures.harvested(),
    estate: fixtures.stranger_key,
    holder: fixtures.stranger_key,
  }
  run_mint(d, fixtures.stranger_key)
}

test estate_must_sign_its_own_mint() fail {
  run_mint(fixtures.harvested(), fixtures.stranger_key)
}

test cannot_create_lot_already_past_harvest() fail {
  let d = LotDatum {
    ..fixtures.processed(),
    lot_name: fixtures.harvested().lot_name,
  }
  run_mint(d, fixtures.estate_key)
}

test mint_must_not_carry_a_grade_group() fail {
  // grade is added by the factory at Processed, never at mint
  let d = LotDatum {
    ..fixtures.harvested(),
    processing: Some(fixtures.processing()),
  }
  run_mint(d, fixtures.estate_key)
}

test mint_requires_schema_version_2() fail {
  run_mint(
    LotDatum { ..fixtures.harvested(), schema_version: 1 },
    fixtures.estate_key,
  )
}

test mint_requires_exactly_one_digest() fail {
  let d = LotDatum {
    ..fixtures.harvested(),
    checkpoint_digests: [fixtures.digest_1, fixtures.digest_2],
  }
  run_mint(d, fixtures.estate_key)
}

test mint_requires_a_positive_green_leaf_weight() fail {
  let o = types.Origin { ..fixtures.origin(), green_leaf_weight_g: 0 }
  run_mint(LotDatum { ..fixtures.harvested(), origin: o }, fixtures.estate_key)
}

test mint_requires_the_lot_name_derived_from_the_seed() fail {
  let d = LotDatum { ..fixtures.harvested(), lot_name: #"00" }
  run_mint(d, fixtures.estate_key)
}

// ---- spend: happy path through the whole journey ----------------------

test full_journey() {
  and {
    run_advance(
      fixtures.harvested(),
      fixtures.processed(),
      fixtures.factory_key,
    ),
    run_advance(fixtures.processed(), fixtures.brokered(), fixtures.broker_key),
    run_advance(fixtures.brokered(), fixtures.sold(), fixtures.auction_key),
    run_advance(fixtures.sold(), fixtures.exported(), fixtures.exporter_key),
  }
}

// ---- spend: the contract must reject these ----------------------------

test wrong_role_rejected() {
  // Broker tries to sign the factory step.
  let p = LotDatum { ..fixtures.processed(), holder: fixtures.broker_key }
  !run_advance(fixtures.harvested(), p, fixtures.broker_key)
}

test skipping_a_stage_rejected() {
  // Harvested straight to Brokered.
  let b = LotDatum { ..fixtures.brokered(), processing: None }
  !run_advance(fixtures.harvested(), b, fixtures.broker_key)
}

test unsigned_checkpoint_rejected() {
  // Correct holder in the datum, but a stranger signed the tx.
  !run_advance(
    fixtures.harvested(),
    fixtures.processed(),
    fixtures.stranger_key,
  )
}

test editing_origin_rejected() {
  let o = types.Origin { ..fixtures.origin(), tea_region: "Fake" }
  let p = LotDatum { ..fixtures.processed(), origin: o }
  !run_advance(fixtures.harvested(), p, fixtures.factory_key)
}

test sold_without_a_sale_rejected() {
  let s = LotDatum { ..fixtures.sold(), sale: None }
  !run_advance(fixtures.brokered(), s, fixtures.auction_key)
}

test exported_lot_is_frozen() {
  !run_advance(fixtures.exported(), fixtures.exported(), fixtures.exporter_key)
}

test cannot_advance_without_a_new_digest() {
  let p = LotDatum {
    ..fixtures.processed(),
    checkpoint_digests: [fixtures.digest_1],
  }
  !run_advance(fixtures.harvested(), p, fixtures.factory_key)
}

test two_lots_in_one_transaction_rejected() fail {
  // double-satisfaction guard: a second script input makes the spend fail
  let old = fixtures.harvested()
  let new = fixtures.processed()
  let other_ref = OutputReference {
    transaction_id: #"20720720720720720720720720720720720720720720720720720720720720ff",
    output_index: 1,
  }
  let tx = Transaction {
    ..advance_tx(old, new, fixtures.factory_key),
    inputs: [
      Input { output_reference: lot_ref(), output: passport_output(old) },
      Input { output_reference: other_ref, output: passport_output(old) },
    ],
  }
  lot_tracker.spend(fixtures.registry(), Some(old), Advance, lot_ref(), tx)
}
