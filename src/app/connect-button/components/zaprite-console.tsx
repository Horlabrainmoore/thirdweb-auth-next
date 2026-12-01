"use client";

import { useState, type FormEvent } from "react";
import { signLoginPayload } from "thirdweb/auth";
import { useActiveAccount } from "thirdweb/react";
import { loginZapriteAdmin, generatePayload, logout } from "../actions/auth";

type ZapriteOrder = {
  id: string;
  orgId?: string;
  status?: string;
  currency?: string;
  totalAmount?: number;
  amount?: number;
  label?: string | null;
  orderType?: string;
  createdAt?: string;
  paidAt?: string | null;
  checkoutUrl?: string;
  customerData?: { name?: string | null; email?: string | null };
};

type OrdersResponse = {
  items: ZapriteOrder[];
  meta?: { page?: number; pagesCount?: number; itemsCount?: number };
  webhookSyncedAt?: Record<string, string>;
};

const currencies = ["USD", "USDC", "USDT", "BTC", "LBTC"] as const;
const statusOptions = ["PENDING", "PROCESSING", "PAID", "OVERPAID", "UNDERPAID", "COMPLETE", "ABANDONED"] as const;

function responseError(body: unknown, fallback: string) {
  return typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
    ? body.error
    : fallback;
}

function displayAmount(order: ZapriteOrder) {
  const rawAmount = order.totalAmount ?? order.amount;
  if (typeof rawAmount !== "number" || !Number.isFinite(rawAmount)) return "Amount unavailable";
  const currency = order.currency ?? "";
  const decimals = currency === "BTC" || currency === "LBTC" ? 8 : currency === "USDC" || currency === "USDT" ? 6 : 2;
  const majorAmount = rawAmount / 10 ** decimals;
  if (currency === "USD") {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(majorAmount);
  }
  return `${majorAmount.toLocaleString(undefined, { maximumFractionDigits: decimals })} ${currency}`;
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function ZapriteConsole() {
  const account = useActiveAccount();
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [orders, setOrders] = useState<OrdersResponse | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [status, setStatus] = useState("");
  const [amount, setAmount] = useState("10.00");
  const [currency, setCurrency] = useState<(typeof currencies)[number]>("USD");
  const [label, setLabel] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [checkoutUrl, setCheckoutUrl] = useState("");
  const [notice, setNotice] = useState("");

  async function loadOrders(nextPage = 1, nextSearch = search, nextStatus = status) {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(nextPage) });
      if (nextSearch) query.set("search", nextSearch);
      if (nextStatus) query.set("status", nextStatus);
      const response = await fetch(`/api/zaprite/orders?${query}`, { cache: "no-store" });
      const body: unknown = await response.json();
      if (!response.ok) {
        if (response.status === 401) setAuthorized(false);
        throw new Error(responseError(body, "Could not load Zaprite orders."));
      }
      setOrders(body as OrdersResponse);
      setPage(nextPage);
      setAuthorized(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load Zaprite orders.");
    } finally {
      setLoading(false);
    }
  }

  async function unlockAdmin() {
    if (!account) {
      setError("Connect the configured admin wallet first.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const payload = await generatePayload({ address: account.address, chainId: 1 });
      const signedPayload = await signLoginPayload({ account, payload });
      await loginZapriteAdmin(signedPayload);
      setAuthorized(true);
      await loadOrders(1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Wallet authorization failed.");
    } finally {
      setLoading(false);
    }
  }

  async function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setNotice("");
    setCheckoutUrl("");
    try {
      const response = await fetch("/api/zaprite/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, currency, label, customerEmail }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(responseError(body, "Order creation failed."));
      const createdOrder = (body as { order: ZapriteOrder }).order;
      setCheckoutUrl(createdOrder.checkoutUrl ?? "");
      setNotice(`Order ${createdOrder.id} created. Share the hosted checkout link with your customer.`);
      setLabel("");
      setCustomerEmail("");
      await loadOrders(1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Order creation failed.");
    } finally {
      setLoading(false);
    }
  }

  async function signOut() {
    await logout();
    setAuthorized(false);
    setOrders(null);
    setCheckoutUrl("");
    setNotice("Admin session ended.");
    setError("");
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextSearch = searchInput.trim().slice(0, 120);
    setSearch(nextSearch);
    void loadOrders(1, nextSearch, status);
  }

  function changeStatus(nextStatus: string) {
    setStatus(nextStatus);
    void loadOrders(1, search, nextStatus);
  }

  return (
    <section className="zaprite-page" aria-labelledby="zaprite-title">
      <div className="zaprite-heading">
        <div>
          <div className="breadcrumbs"><span>Payments</span><span>/</span><strong>Zaprite</strong></div>
          <h2 id="zaprite-title">Zaprite orders</h2>
          <p>Create hosted checkout orders and monitor payment status from your Zaprite organization.</p>
        </div>
        <span className="zaprite-live-tag"><span /> Organization API</span>
      </div>

      {!authorized ? (
        <section className="surface zaprite-access" aria-labelledby="zaprite-access-title">
          <span className="zaprite-lock-mark" aria-hidden="true">Z</span>
          <div>
            <span className="panel-kicker">RESTRICTED AREA</span>
            <h3 id="zaprite-access-title">Admin wallet required</h3>
            <p>Only the configured EVM admin wallet can create orders or view organization-wide order data. Verify the wallet or restore an existing admin session.</p>
            <div className="zaprite-access-actions">
              <button type="button" className="zaprite-primary-button" onClick={unlockAdmin} disabled={loading || !account}>
                {loading ? "Verifying wallet…" : "Sign in with admin wallet"}
              </button>
              <button type="button" className="quiet-button" onClick={() => void loadOrders(1)} disabled={loading}>
                {loading ? "Checking session…" : "Restore saved session"}
              </button>
            </div>
            {!account && <p className="zaprite-muted-note">Connect the allowlisted wallet using the wallet control above.</p>}
          </div>
        </section>
      ) : (
        <>
          <div className="zaprite-toolbar">
            <div className="zaprite-session"><span className="zaprite-session-dot" /><div><strong>Admin session active</strong><span>Order actions are limited to the allowlisted wallet.</span></div></div>
            <div className="zaprite-toolbar-actions">
              <button type="button" className="quiet-button" onClick={() => void loadOrders(page)} disabled={loading}>{loading ? "Refreshing…" : "Refresh orders"}</button>
              <button type="button" className="quiet-button" onClick={signOut}>Sign out</button>
            </div>
          </div>

          <div className="zaprite-grid">
            <section className="surface zaprite-create-card" aria-labelledby="zaprite-create-title">
              <div className="panel-head">
                <div><span className="panel-kicker">HOSTED CHECKOUT</span><h3 id="zaprite-create-title">Create an order</h3><p>Customers complete payment on Zaprite Checkout.</p></div>
              </div>
              <form className="zaprite-order-form" onSubmit={createOrder}>
                <div className="zaprite-field-row">
                  <div className="zaprite-field"><label htmlFor="zaprite-amount">Amount</label><input id="zaprite-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(event) => setAmount(event.target.value)} required maxLength={22} /></div>
                  <div className="zaprite-field"><label htmlFor="zaprite-currency">Currency</label><select id="zaprite-currency" value={currency} onChange={(event) => setCurrency(event.target.value as (typeof currencies)[number])}>{currencies.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
                </div>
                <div className="zaprite-field"><label htmlFor="zaprite-label">Order description</label><input id="zaprite-label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Consulting session" required maxLength={255} /></div>
                <div className="zaprite-field"><label htmlFor="zaprite-email">Customer email <span>Optional</span></label><input id="zaprite-email" type="email" autoComplete="email" value={customerEmail} onChange={(event) => setCustomerEmail(event.target.value)} maxLength={254} placeholder="customer@example.com" /></div>
                <p className="zaprite-form-hint">The server validates amounts and keeps your Zaprite API credential private.</p>
                <button type="submit" className="zaprite-primary-button" disabled={loading}>{loading ? "Creating order…" : "Create hosted checkout"}<span aria-hidden="true">↗</span></button>
              </form>
              {notice && <div className="zaprite-success" role="status">{notice}{checkoutUrl && <a href={checkoutUrl} target="_blank" rel="noopener noreferrer">Open checkout <span aria-hidden="true">↗</span></a>}</div>}
            </section>

            <section className="surface zaprite-orders-card" aria-labelledby="zaprite-orders-title">
              <div className="panel-head zaprite-orders-head">
                <div><span className="panel-kicker">ORGANIZATION</span><h3 id="zaprite-orders-title">Order activity</h3><p>{orders?.meta?.itemsCount ?? "Live"} orders · synced from Zaprite</p></div>
                <span className="zaprite-count">{orders?.items?.length ?? 0}</span>
              </div>
              <div className="zaprite-filters">
                <form className="zaprite-search-form" onSubmit={submitSearch}>
                  <label className="sr-only" htmlFor="zaprite-search">Search orders</label>
                  <input id="zaprite-search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Search order or customer" maxLength={120} />
                  <button type="submit" aria-label="Search orders" disabled={loading}>Search</button>
                </form>
                <label className="sr-only" htmlFor="zaprite-status">Filter by order status</label>
                <select id="zaprite-status" value={status} onChange={(event) => changeStatus(event.target.value)}>
                  <option value="">All statuses</option>
                  {statusOptions.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </div>

              {orders ? orders.items.length ? (
                <div className="zaprite-order-list">
                  {orders.items.map((order) => {
                    const customer = order.customerData?.name || order.customerData?.email || "Customer not provided";
                    const syncedAt = orders.webhookSyncedAt?.[order.id];
                    return (
                      <article className="zaprite-order-row" key={order.id}>
                        <div className="zaprite-order-main">
                          <div className="zaprite-order-title"><strong>{order.label || order.orderType || "Zaprite order"}</strong><span className={`zaprite-status status-${(order.status || "unknown").toLowerCase()}`}>{order.status || "Unknown"}</span></div>
                          <p>{customer}</p>
                          <div className="zaprite-order-meta"><code>{order.id}</code><span>{formatDate(order.createdAt)}</span></div>
                          {syncedAt && <p className="zaprite-sync-note">Webhook synced {formatDate(syncedAt)}</p>}
                        </div>
                        <div className="zaprite-order-side"><strong>{displayAmount(order)}</strong>{order.checkoutUrl && <a href={order.checkoutUrl} target="_blank" rel="noopener noreferrer">Checkout <span aria-hidden="true">↗</span></a>}</div>
                      </article>
                    );
                  })}
                </div>
              ) : <div className="zaprite-empty"><strong>No orders match these filters</strong><span>Try another search or create a hosted checkout order.</span></div> : (
                <div className="zaprite-empty"><strong>Load organization orders</strong><span>Zaprite order records are fetched on demand and never cached in the browser.</span><button type="button" className="quiet-button" onClick={() => void loadOrders(1)} disabled={loading}>{loading ? "Loading…" : "Load orders"}</button></div>
              )}

              {orders && (orders.meta?.pagesCount ?? 1) > 1 && <div className="zaprite-pagination"><span>Page {page} of {orders.meta?.pagesCount}</span><div><button type="button" className="quiet-button" onClick={() => void loadOrders(page - 1)} disabled={loading || page <= 1}>Previous</button><button type="button" className="quiet-button" onClick={() => void loadOrders(page + 1)} disabled={loading || page >= (orders.meta?.pagesCount ?? 1)}>Next</button></div></div>}
            </section>
          </div>
          <p className="zaprite-footnote">Payment status updates arrive through <code>/api/zaprite/webhook</code>. The webhook handler fetches the order directly from Zaprite before recording its status.</p>
        </>
      )}

      {error && <p className="zaprite-error" role="alert">{error}</p>}
    </section>
  );
}
