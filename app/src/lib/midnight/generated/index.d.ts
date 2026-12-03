import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export enum Phase { BIDDING = 0, REVEAL = 1, CLOSED = 2 }

export type Witnesses<PS> = {
  localSk(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  bidAmount(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, bigint];
  bidSalt(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
}

export type ImpureCircuits<PS> = {
  placeBid(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  startReveal(context: __compactRuntime.CircuitContext<PS>, startPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  lowerThreshold(context: __compactRuntime.CircuitContext<PS>,
                 newPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  claimWin(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  closeNoSale(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type ProvableCircuits<PS> = {
  placeBid(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  startReveal(context: __compactRuntime.CircuitContext<PS>, startPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  lowerThreshold(context: __compactRuntime.CircuitContext<PS>,
                 newPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  claimWin(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  closeNoSale(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type PureCircuits = {
}

export type Circuits<PS> = {
  placeBid(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  startReveal(context: __compactRuntime.CircuitContext<PS>, startPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  lowerThreshold(context: __compactRuntime.CircuitContext<PS>,
                 newPrice_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  claimWin(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
  closeNoSale(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type Ledger = {
  readonly phase: Phase;
  readonly auctioneer: Uint8Array;
  readonly lotId: Uint8Array;
  readonly reservePrice: bigint;
  commitments: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): Uint8Array;
    [Symbol.iterator](): Iterator<[Uint8Array, Uint8Array]>
  };
  readonly bidCount: bigint;
  readonly threshold: bigint;
  readonly winner: Uint8Array;
  readonly winningPrice: bigint;
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>,
               lot_0: Uint8Array,
               reserve_0: bigint): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;
