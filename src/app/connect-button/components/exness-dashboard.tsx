"use client";

import { useMemo, useState, type FormEvent } from "react";
import { signLoginPayload } from "thirdweb/auth";
import { ConnectButton, useActiveAccount } from "thirdweb/react";
import { useRouter } from "next/navigation";
import { client } from "../../../lib/client";
import { baseChain, supportedEvmChains } from "../../../lib/evm-chains";
import { generatePayload, login, logout } from "../actions/auth";

type Position = {
  position_id: string;
  instrument: string;
  direction: "buy" | "sell";
  volume: string;
  open_price: string;
  state?: string;
  create_time?: string;
  swap?: string;
  commission?: string;
};

type AccountState = {
  balance: string;
  equity: string;
  used_margin: string;
};

type Snapshot = {
  account_state: AccountState;
  positions: Position[];
  orders: Record<string, unknown>[];
};

type InstrumentConditions = {
  instrument: string;
  description?: string;
  trade_mode?: string;
  exec_mode?: string;
  volume_min?: string | null;
  volume_max?: string | null;
  volume_step?: string | null;
  point_digits?: number;
};

type InitialState =
  | { state: "setup" }
  | { state: "sign-in" }
  | { state: "denied" }
  | { state: "error"; message: string }
  | { state: "ready"; accountId: string; snapshot: Snapshot; instruments: string[]; conditions: InstrumentConditions | null };

type ApiResponse = {
  error?: string;
  configured?: boolean;
  snapshot?: Snapshot;
  instruments?: string[];
  conditions?: InstrumentConditions;
  operation_id?: string;
  status?: string;
  error_message?: string;
};

function amount(value?: string, currency = "USD") {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(number);
}

function dateTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function messageFrom(body: ApiResponse, fallback: string) {
  return typeof body.error === "string" ? body.error : fallback;
}

export function ExnessDashboard({ initialState }: { initialState: InitialState }) {
  const router = useRouter();
  const account = useActiveAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [snapshot, setSnapshot] = useState(initialState.state === "ready" ? initialState.snapshot : null);
  const [instruments, setInstruments] = useState(initialState.state === "ready" ? initialState.instruments : []);
  const [conditions, setConditions] = useState(initialState.state === "ready" ? initialState.conditions : null);
  const [accountId] = useState(initialState.state === "ready" ? initialState.accountId : "");
  const [instrument, setInstrument] = useState(initialState.state === "ready" ? initialState.instruments[0] ?? "" : "");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [volume, setVolume] = useState(initialState.state === "ready" ? initialState.conditions?.volume_min ?? "0.01" : "0.01");
  const [price, setPrice] = useState("");
  const [stopLossPrice, setStopLossPrice] = useState("");
  const [takeProfitPrice, setTakeProfitPrice] = useState("");
  const [confirmation, setConfirmation] = useState(false);
  const [confirmationPhrase, setConfirmationPhrase] = useState("");
  const [pendingOrderKey, setPendingOrderKey] = useState<{ fingerprint: string; key: string } | null>(null);
  const [operationId, setOperationId] = useState("");
  const [operationStatus, setOperationStatus] = useState("");
  const [reconciliationRequired, setReconciliationRequired] = useState(false);
  const [reconciliationPhrase, setReconciliationPhrase] = useState("");
  const [positionToClose, setPositionToClose] = useState<Position | null>(null);
  const [closePhrase, setClosePhrase] = useState("");
  const ready = initialState.state === "ready";

  const freeMargin = useMemo(() => {
    if (!snapshot) return "—";
    const equity = Number(snapshot.account_state.equity);
    const margin = Number(snapshot.account_state.used_margin);
    return Number.isFinite(equity - margin) ? amount(String(equity - margin)) : "—";
  }, [snapshot]);

  async function signIn() {
    if (!account) {
      setError("Connect the Exness operator wallet before signing in.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const payload = await generatePayload({ address: account.address, chainId: 1 });
      const signedPayload = await signLoginPayload({ account, payload });
      const accepted = await login(signedPayload);
      if (!accepted) throw new Error("The wallet signature could not be verified.");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Wallet authorization failed.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await logout();
    router.refresh();
  }

  async function refreshSnapshot() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/exness", { cache: "no-store" });
      const body = await response.json() as ApiResponse;
      if (!response.ok || !body.snapshot) throw new Error(messageFrom(body, "Could not refresh the Exness account."));
      setSnapshot(body.snapshot);
      setInstruments(body.instruments ?? []);
      setNotice("Account snapshot refreshed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not refresh the Exness account.");
    } finally {
      setBusy(false);
    }
  }

  async function loadInstrumentConditions(nextInstrument: string) {
    setInstrument(nextInstrument);
    setPrice("");
    setConditions(null);
    setError("");
    if (!nextInstrument) return;
    try {
      const response = await fetch(`/api/exness?view=conditions&instrument=${encodeURIComponent(nextInstrument)}`, { cache: "no-store" });
      const body = await response.json() as ApiResponse;
      if (!response.ok || !body.conditions) throw new Error(messageFrom(body, "Could not load this instrument’s trading rules."));
      setConditions(body.conditions);
      setVolume(body.conditions.volume_min ?? "0.01");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this instrument’s trading rules.");
    }
  }

  async function submitOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmation || confirmationPhrase !== "PLACE LIVE ORDER") {
      setError("Review the details, confirm the live-trading warning, and type PLACE LIVE ORDER.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setOperationId("");
    setOperationStatus("");
    const fingerprint = JSON.stringify({
      action: "open_position",
      instrument,
      side,
      volume,
      price: price || null,
      stopLossPrice: stopLossPrice || null,
      takeProfitPrice: takeProfitPrice || null,
    });
    const idempotencyKey = pendingOrderKey?.fingerprint === fingerprint
      ? pendingOrderKey.key
      : crypto.randomUUID();
    setPendingOrderKey({ fingerprint, key: idempotencyKey });
    try {
      const response = await fetch("/api/exness", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "open_position",
          instrument,
          side,
          volume,
          price: price || undefined,
          stopLossPrice: stopLossPrice || undefined,
          takeProfitPrice: takeProfitPrice || undefined,
          idempotencyKey,
          confirmation: confirmationPhrase,
        }),
      });
      const body = await response.json() as ApiResponse;
      if (!response.ok) throw new Error(messageFrom(body, "The order request was not accepted."));
      setPendingOrderKey(null);
      setOperationId(body.operation_id ?? "");
      setNotice(body.operation_id
        ? `Order request accepted. Operation ${body.operation_id} is processing; it is not confirmed until Exness reports a final state.`
        : "Order request accepted by Exness. Refresh the account snapshot to reconcile the final state.");
      setConfirmation(false);
      setConfirmationPhrase("");
      if (body.operation_id) await checkOperation(body.operation_id, false);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "The order request could not be confirmed. Reconcile the account before retrying.";
      setError(message);
      if (message.includes("reconcile account state before repeating")) setReconciliationRequired(true);
    } finally {
      setBusy(false);
    }
  }

  async function checkOperation(id = operationId, showLoading = true) {
    if (!id) return;
    if (showLoading) setBusy(true);
    try {
      const response = await fetch(`/api/exness/operations/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await response.json() as ApiResponse;
      if (!response.ok) throw new Error(messageFrom(body, "Could not check the operation status."));
      setOperationStatus(body.status ?? "unknown");
      if (body.status === "confirmed") {
        setNotice(`Operation ${id} confirmed by Exness.`);
        await refreshSnapshot();
      } else if (body.status === "rejected" || body.status === "failed") {
        setError(body.error_message ?? `Operation ${id} ${body.status}.`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not check the operation status.");
    } finally {
      if (showLoading) setBusy(false);
    }
  }

  async function submitClose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!positionToClose || closePhrase !== "CLOSE POSITION") {
      setError("Type CLOSE POSITION to confirm the live close request.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/exness/positions/${encodeURIComponent(positionToClose.position_id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: closePhrase, idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json() as ApiResponse;
      if (!response.ok) throw new Error(messageFrom(body, "The close request was not accepted."));
      setNotice(body.operation_id
        ? `Close request accepted. Operation ${body.operation_id} is processing; check its final status before assuming the position is closed.`
        : "Close request accepted. Refresh the account snapshot to reconcile the final state.");
      setOperationId(body.operation_id ?? "");
      setOperationStatus(body.operation_id ? "pending" : "");
      setPositionToClose(null);
      setClosePhrase("");
      await refreshSnapshot();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "The close request could not be confirmed. Reconcile account state before retrying.";
      setError(message);
      if (message.includes("reconcile account state before repeating")) setReconciliationRequired(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="exness-shell font-sans">
      <header className="exness-topbar">
        <a className="exness-brand" href="/" aria-label="BrainPay Exness trading desk home">
          <span className="brand-mark" aria-hidden="true">B</span>
          <span>BrainPay <strong>TRADING DESK</strong></span>
        </a>
        <div className="topbar-actions">
          <span className={`connection-state ${ready ? "is-connected" : "is-setup"}`}>
            <span className="state-dot" />{ready ? "Account connected" : "Setup required"}
          </span>
          <ConnectButton
            client={client}
            chain={baseChain}
            chains={[...supportedEvmChains]}
            autoConnect={false}
            connectButton={{ label: "Connect operator wallet" }}
          />
        </div>
      </header>

      {initialState.state === "setup" ? (
        <main className="access-shell">
          <section className="access-card" aria-labelledby="setup-title">
            <p className="eyebrow">EXNESS · API CONNECTION</p>
            <h1 id="setup-title">Connect your trading account</h1>
            <p className="access-copy">The console is ready for live account data and orders. Configure the account credentials as server-only Vercel project variables to unlock it.</p>
            <div className="setup-list" aria-label="Required server environment variables">
              {["EXN_DISCOVERY_BASE_URL", "EXN_API_KEY", "EXN_ED25519_PRIVATE_KEY", "EXN_ACCOUNT_ID", "EXN_ADMIN_WALLET"].map((name) => (
                <div className="setup-row" key={name}><code className="font-mono">{name}</code><span>Required</span></div>
              ))}
            </div>
            <div className="safety-note"><span aria-hidden="true">i</span><p>Keep the API key and signing key server-side. The operator wallet is the only wallet allowed to view this account or submit trades. Live actions require typed confirmation.</p></div>
            <p className="settings-hint">Add these values in the Vercel project’s Vars settings. This screen never accepts or stores API secrets in the browser.</p>
          </section>
        </main>
      ) : initialState.state === "sign-in" || initialState.state === "denied" ? (
        <main className="access-shell">
          <section className="access-card" aria-labelledby="signin-title">
            <p className="eyebrow">EXNESS · OPERATOR ACCESS</p>
            <h1 id="signin-title">Sign in to the trading desk</h1>
            <p className="access-copy">Connect the wallet configured as <code>EXN_ADMIN_WALLET</code> and sign the session request. This does not authorize a blockchain transaction.</p>
            {initialState.state === "denied" && <p className="inline-error" role="alert">The current wallet session is not authorized for this Exness account. Connect the configured operator wallet and sign in again.</p>}
            {error && <p className="inline-error" role="alert">{error}</p>}
            <button className="primary-button" type="button" disabled={!account || busy} onClick={signIn}>
              {busy ? "Verifying wallet…" : account ? "Sign in with operator wallet" : "Connect wallet to continue"}
            </button>
            <p className="settings-hint">Only the configured operator wallet can access account balances, positions, and trade controls.</p>
          </section>
        </main>
      ) : initialState.state === "error" ? (
        <main className="access-shell">
          <section className="access-card" aria-labelledby="error-title">
            <p className="eyebrow">EXNESS · CONNECTION STATUS</p>
            <h1 id="error-title">Account data unavailable</h1>
            <p className="inline-error" role="alert">{initialState.message}</p>
            <button className="secondary-button" type="button" onClick={() => router.refresh()}>Try again</button>
          </section>
        </main>
      ) : (
        <main className="desk-main">
          <div className="desk-heading">
            <div>
              <p className="eyebrow">EXNESS · LIVE ACCOUNT</p>
              <h1>Trading desk</h1>
              <p className="heading-copy">Monitor exposure and manage market positions from one controlled workspace.</p>
            </div>
            <div className="heading-tools">
              <span className="account-tag"><span>ACCOUNT</span><strong>{accountId}</strong></span>
              <button className="secondary-button" type="button" onClick={refreshSnapshot} disabled={busy}>Refresh account</button>
              <button className="text-button" type="button" onClick={signOut}>Sign out</button>
            </div>
          </div>

          {error && <p className="inline-error" role="alert">{error}</p>}
          {notice && <p className="inline-notice" role="status">{notice}</p>}

          <section className="metric-grid" aria-label="Account overview">
            <article className="metric-card"><span>Balance</span><strong>{amount(snapshot?.account_state.balance)}</strong><small>Realized account funds</small></article>
            <article className="metric-card metric-emphasis"><span>Equity</span><strong>{amount(snapshot?.account_state.equity)}</strong><small>Balance plus unrealized P&amp;L</small></article>
            <article className="metric-card"><span>Free margin</span><strong>{freeMargin}</strong><small>Equity less used margin</small></article>
          </section>

          {operationId && <section className="operation-banner" aria-live="polite">
            <div><span className="eyebrow">ORDER OPERATION</span><strong>#{operationId}</strong>{operationStatus && <span className={`operation-status status-${operationStatus}`}>{operationStatus}</span>}</div>
            {operationStatus !== "confirmed" && <button className="quiet-button" type="button" disabled={busy} onClick={() => checkOperation()}>Check final status</button>}
          </section>}

          <div className="trading-grid">
            <section className="panel order-panel" aria-labelledby="order-title">
              <div className="panel-heading"><div><p className="eyebrow">MARKET EXECUTION</p><h2 id="order-title">Open position</h2></div><span className="live-tag"><span className="state-dot" />LIVE</span></div>
              <form onSubmit={submitOrder}>
                <div className="field-group">
                  <label htmlFor="instrument">Instrument</label>
                  <select id="instrument" value={instrument} onChange={(event) => loadInstrumentConditions(event.target.value)} required>
                    {instruments.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
                  </select>
                  {conditions && <span className="field-hint">{conditions.description ?? conditions.exec_mode ?? "Conditions loaded"} · {conditions.trade_mode === "enabled" ? "Trading enabled" : "Not available"}</span>}
                </div>
                <div className="field-group">
                  <span className="field-label">Direction</span>
                  <div className="side-toggle" role="group" aria-label="Position direction">
                    <button type="button" aria-pressed={side === "buy"} className={side === "buy" ? "side-buy selected" : "side-buy"} onClick={() => setSide("buy")}>Buy</button>
                    <button type="button" aria-pressed={side === "sell"} className={side === "sell" ? "side-sell selected" : "side-sell"} onClick={() => setSide("sell")}>Sell</button>
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="volume">Volume</label>
                  <input id="volume" inputMode="decimal" autoComplete="off" value={volume} onChange={(event) => setVolume(event.target.value)} required maxLength={20} />
                  <span className="field-hint">{conditions?.volume_min && conditions?.volume_max && conditions?.volume_step ? `Range ${conditions.volume_min}–${conditions.volume_max} · step ${conditions.volume_step}` : "Volume is checked against live instrument limits before submission."}</span>
                </div>
                {conditions?.exec_mode === "instant" && <div className="field-group"><label htmlFor="price">Requested price</label><input id="price" inputMode="decimal" autoComplete="off" value={price} onChange={(event) => setPrice(event.target.value)} required maxLength={24} /><span className="field-hint">Instant execution requires a current requested price.</span></div>}
                <details className="protection-fields">
                  <summary>Optional stop levels</summary>
                  <div className="protection-grid">
                    <div className="field-group"><label htmlFor="stop-loss">Stop loss</label><input id="stop-loss" inputMode="decimal" autoComplete="off" value={stopLossPrice} onChange={(event) => setStopLossPrice(event.target.value)} maxLength={24} placeholder="Price" /></div>
                    <div className="field-group"><label htmlFor="take-profit">Take profit</label><input id="take-profit" inputMode="decimal" autoComplete="off" value={takeProfitPrice} onChange={(event) => setTakeProfitPrice(event.target.value)} maxLength={24} placeholder="Price" /></div>
                  </div>
                </details>
                <div className="trade-confirmation">
                  <label className="confirm-check"><input type="checkbox" checked={confirmation} onChange={(event) => setConfirmation(event.target.checked)} /><span>I understand this submits a live market order to my Exness account.</span></label>
                  <label htmlFor="confirm-order" className="confirm-label">Type <strong>PLACE LIVE ORDER</strong> to enable submission</label>
                  <input id="confirm-order" value={confirmationPhrase} onChange={(event) => setConfirmationPhrase(event.target.value)} autoComplete="off" spellCheck={false} />
                </div>
                <button className="primary-button trade-button" type="submit" disabled={busy || !confirmation || confirmationPhrase !== "PLACE LIVE ORDER" || !instrument}>
                  {busy ? "Submitting securely…" : `Place live ${side} order`}
                </button>
                <p className="execution-note">No automatic retries. If a request times out, reconcile account and operation state before submitting again.</p>
              </form>
            </section>

            <section className="panel positions-panel" aria-labelledby="positions-title">
              <div className="panel-heading"><div><p className="eyebrow">CURRENT EXPOSURE</p><h2 id="positions-title">Open positions</h2></div><span className="count-tag">{snapshot?.positions.length ?? 0}</span></div>
              {snapshot?.positions.length ? (
                <div className="table-scroll">
                  <table className="positions-table">
                    <thead><tr><th scope="col">Instrument</th><th scope="col">Side</th><th scope="col">Volume</th><th scope="col">Open price</th><th scope="col">Opened</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>{snapshot.positions.map((position) => <tr key={position.position_id}>
                      <th scope="row"><strong>{position.instrument}</strong><span>#{position.position_id}</span></th>
                      <td><span className={`direction direction-${position.direction}`}>{position.direction}</span></td>
                      <td>{position.volume}</td><td>{position.open_price}</td><td>{dateTime(position.create_time)}</td>
                      <td><button className="close-button" type="button" onClick={() => { setPositionToClose(position); setClosePhrase(""); }}>Close</button></td>
                    </tr>)}</tbody>
                  </table>
                </div>
              ) : <div className="empty-state"><span className="empty-mark" aria-hidden="true">—</span><strong>No open positions</strong><p>Positions opened through the order panel will appear here after Exness confirms them.</p></div>}
              <div className="positions-foot"><span>Account margin in use</span><strong>{amount(snapshot?.account_state.used_margin)}</strong></div>
            </section>
          </div>
          <footer className="desk-footer"><span>Market data and order state are served by Exness.</span><button className="text-button" type="button" onClick={signOut}>End operator session</button></footer>
        </main>
      )}

      {positionToClose && <div className="modal-backdrop" role="presentation">
        <section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="close-dialog-title" aria-describedby="close-dialog-copy">
          <p className="eyebrow">LIVE POSITION ACTION</p>
          <h2 id="close-dialog-title">Close {positionToClose.instrument} position?</h2>
          <p id="close-dialog-copy">This sends a full-close request for position <strong>#{positionToClose.position_id}</strong> ({positionToClose.direction} {positionToClose.volume}). Exness confirms the final result asynchronously.</p>
          <form onSubmit={submitClose}>
            <label htmlFor="close-confirmation">Type <strong>CLOSE POSITION</strong> to continue</label>
            <input id="close-confirmation" autoFocus value={closePhrase} onChange={(event) => setClosePhrase(event.target.value)} autoComplete="off" spellCheck={false} />
            <div className="modal-actions"><button className="secondary-button" type="button" onClick={() => setPositionToClose(null)}>Cancel</button><button className="danger-button" type="submit" disabled={busy || closePhrase !== "CLOSE POSITION"}>{busy ? "Submitting…" : "Submit close request"}</button></div>
          </form>
        </section>
      </div>}
    </div>
  );
}
