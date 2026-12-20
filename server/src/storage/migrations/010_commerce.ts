import {
  DISCOUNT_KINDS,
  INTERVALS,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_REQUEST_STATUSES,
  PAYMENT_STATUSES,
  PRICE_STATUSES,
  PRODUCT_STATUSES,
  QUOTE_STATUSES,
  REFUND_STATUSES,
  SUBSCRIPTION_STATUSES,
} from '../../domain/commerce.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const DATE = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"

export const migration010: MigrationDefinition = {
  version: 10,
  name: 'commerce',
  up(db) {
    db.exec(`
      CREATE TABLE products (${BASE_COLUMNS},
        name         TEXT NOT NULL,
        description  TEXT,
        tax_category TEXT,
        status       TEXT NOT NULL CHECK (status IN (${inList(PRODUCT_STATUSES)}))
      );
      CREATE INDEX idx_products_status ON products(workspace_id, status);
      CREATE TABLE product_variants (${BASE_COLUMNS},
        product_id TEXT NOT NULL REFERENCES products(id),
        sku        TEXT,
        name       TEXT NOT NULL,
        on_hand    INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
        reserved   INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
        CHECK (reserved <= on_hand),
        UNIQUE (workspace_id, sku)
      );
      CREATE INDEX idx_variants_product ON product_variants(product_id);
      CREATE TABLE prices (${BASE_COLUMNS},
        product_id   TEXT NOT NULL REFERENCES products(id),
        label        TEXT NOT NULL,
        currency     TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        interval     TEXT CHECK (interval IS NULL OR interval IN (${inList(INTERVALS)})),
        trial_days   INTEGER NOT NULL DEFAULT 0 CHECK (trial_days >= 0),
        is_default   INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        status       TEXT NOT NULL CHECK (status IN (${inList(PRICE_STATUSES)}))
      );
      CREATE INDEX idx_prices_product ON prices(product_id, status);
      CREATE UNIQUE INDEX idx_prices_default ON prices(product_id) WHERE is_default = 1 AND status = 'active';

      CREATE TABLE quotes (${BASE_COLUMNS},
        contact_id     TEXT NOT NULL REFERENCES contacts(id),
        number         TEXT NOT NULL,
        status         TEXT NOT NULL CHECK (status IN (${inList(QUOTE_STATUSES)})),
        currency       TEXT NOT NULL,
        region         TEXT,
        expires_at     TEXT NOT NULL CHECK (expires_at ${DATE}),
        discount_kind  TEXT CHECK (discount_kind IS NULL OR discount_kind IN (${inList(DISCOUNT_KINDS)})),
        discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
        subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
        discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
        tax_cents      INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
        total_cents    INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
        invoice_id     TEXT REFERENCES invoices(id),
        sent_at        TEXT,
        accepted_at    TEXT,
        UNIQUE (workspace_id, number)
      );
      CREATE INDEX idx_quotes_contact ON quotes(contact_id);
      CREATE INDEX idx_quotes_status ON quotes(workspace_id, status);
      CREATE TABLE quote_lines (${BASE_COLUMNS},
        quote_id    TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
        price_id    TEXT NOT NULL REFERENCES prices(id),
        description TEXT NOT NULL,
        quantity    INTEGER NOT NULL CHECK (quantity >= 1),
        unit_cents  INTEGER NOT NULL CHECK (unit_cents >= 0)
      );
      CREATE INDEX idx_quote_lines_quote ON quote_lines(quote_id);

      ALTER TABLE invoices ADD COLUMN issued_at TEXT;
      ALTER TABLE invoices ADD COLUMN voided_at TEXT;
      ALTER TABLE invoices ADD COLUMN subtotal_cents INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE invoices ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE invoices ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE invoices ADD COLUMN region TEXT;
      ALTER TABLE invoices ADD COLUMN quote_id TEXT REFERENCES quotes(id);
      ALTER TABLE invoices ADD COLUMN notes TEXT;
      CREATE UNIQUE INDEX idx_invoices_quote ON invoices(quote_id) WHERE quote_id IS NOT NULL;
      CREATE TABLE invoice_lines (${BASE_COLUMNS},
        invoice_id  TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        price_id    TEXT REFERENCES prices(id),
        description TEXT NOT NULL,
        quantity    INTEGER NOT NULL CHECK (quantity >= 1),
        unit_cents  INTEGER NOT NULL CHECK (unit_cents >= 0),
        tax_cents   INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0)
      );
      CREATE INDEX idx_invoice_lines_invoice ON invoice_lines(invoice_id);

      CREATE TABLE payment_requests (${BASE_COLUMNS},
        invoice_id   TEXT NOT NULL REFERENCES invoices(id),
        contact_id   TEXT NOT NULL REFERENCES contacts(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        currency     TEXT NOT NULL,
        status       TEXT NOT NULL CHECK (status IN (${inList(PAYMENT_REQUEST_STATUSES)}))
      );
      CREATE INDEX idx_payment_requests_invoice ON payment_requests(invoice_id, status);
      CREATE TABLE payments (${BASE_COLUMNS},
        contact_id         TEXT NOT NULL REFERENCES contacts(id),
        payment_request_id TEXT REFERENCES payment_requests(id),
        amount_cents       INTEGER NOT NULL CHECK (amount_cents > 0),
        currency           TEXT NOT NULL,
        status             TEXT NOT NULL CHECK (status IN (${inList(PAYMENT_STATUSES)})),
        failure_code       TEXT,
        failure_message    TEXT,
        method             TEXT NOT NULL CHECK (method IN (${inList(PAYMENT_METHODS)})),
        card_last4         TEXT CHECK (card_last4 IS NULL OR card_last4 GLOB '[0-9][0-9][0-9][0-9]'),
        idempotency_key    TEXT,
        paid_at            TEXT NOT NULL,
        UNIQUE (workspace_id, idempotency_key),
        CHECK ((status = 'failed') = (failure_code IS NOT NULL))
      );
      CREATE INDEX idx_payments_contact ON payments(contact_id, status);
      CREATE INDEX idx_payments_request ON payments(payment_request_id);
      CREATE TABLE payment_allocations (${BASE_COLUMNS},
        payment_id   TEXT NOT NULL REFERENCES payments(id),
        invoice_id   TEXT NOT NULL REFERENCES invoices(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        removed_at   TEXT
      );
      CREATE INDEX idx_alloc_payment ON payment_allocations(payment_id, removed_at);
      CREATE INDEX idx_alloc_invoice ON payment_allocations(invoice_id, removed_at);
      CREATE TABLE receipts (${BASE_COLUMNS},
        payment_id TEXT NOT NULL UNIQUE REFERENCES payments(id),
        number     TEXT NOT NULL,
        body       TEXT NOT NULL,
        UNIQUE (workspace_id, number)
      );

      CREATE TABLE coupons (${BASE_COLUMNS},
        code            TEXT NOT NULL,
        description     TEXT,
        kind            TEXT NOT NULL CHECK (kind IN (${inList(DISCOUNT_KINDS)})),
        value_bps       INTEGER NOT NULL DEFAULT 0 CHECK (value_bps BETWEEN 0 AND 10000),
        value_cents     INTEGER NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
        currency        TEXT,
        valid_from      TEXT,
        valid_to        TEXT,
        max_redemptions INTEGER CHECK (max_redemptions IS NULL OR max_redemptions >= 1),
        active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        UNIQUE (workspace_id, code)
      );
      CREATE TABLE coupon_products (${BASE_COLUMNS},
        coupon_id  TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id),
        UNIQUE (coupon_id, product_id)
      );

      CREATE TABLE subscriptions (${BASE_COLUMNS},
        contact_id         TEXT NOT NULL REFERENCES contacts(id),
        price_id           TEXT NOT NULL REFERENCES prices(id),
        quantity           INTEGER NOT NULL CHECK (quantity >= 1),
        status             TEXT NOT NULL CHECK (status IN (${inList(SUBSCRIPTION_STATUSES)})),
        region             TEXT,
        trial_ends_at      TEXT,
        current_period_end TEXT NOT NULL,
        paused_at          TEXT,
        cancelled_at       TEXT,
        coupon_id          TEXT REFERENCES coupons(id)
      );
      CREATE INDEX idx_subscriptions_contact ON subscriptions(contact_id, status);
      CREATE INDEX idx_subscriptions_price ON subscriptions(price_id, status);

      CREATE TABLE orders (${BASE_COLUMNS},
        contact_id       TEXT NOT NULL REFERENCES contacts(id),
        number           TEXT NOT NULL,
        status           TEXT NOT NULL CHECK (status IN (${inList(ORDER_STATUSES)})),
        currency         TEXT NOT NULL,
        region           TEXT,
        coupon_id        TEXT REFERENCES coupons(id),
        shipping_address TEXT,
        subtotal_cents   INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
        discount_cents   INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
        tax_cents        INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
        total_cents      INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
        submitted_at     TEXT,
        fulfilled_at     TEXT,
        UNIQUE (workspace_id, number)
      );
      CREATE INDEX idx_orders_contact ON orders(contact_id, status);
      CREATE TABLE order_lines (${BASE_COLUMNS},
        order_id   TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        price_id   TEXT NOT NULL REFERENCES prices(id),
        quantity   INTEGER NOT NULL CHECK (quantity >= 1),
        unit_cents INTEGER NOT NULL CHECK (unit_cents >= 0),
        UNIQUE (order_id, variant_id)
      );
      CREATE INDEX idx_order_lines_variant ON order_lines(variant_id);
      CREATE TABLE coupon_redemptions (${BASE_COLUMNS},
        coupon_id   TEXT NOT NULL REFERENCES coupons(id),
        order_id    TEXT NOT NULL REFERENCES orders(id),
        contact_id  TEXT NOT NULL REFERENCES contacts(id),
        redeemed_at TEXT NOT NULL,
        UNIQUE (coupon_id, order_id)
      );
      CREATE INDEX idx_redemptions_coupon ON coupon_redemptions(coupon_id);

      CREATE TABLE refunds (${BASE_COLUMNS},
        payment_id   TEXT NOT NULL REFERENCES payments(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        status       TEXT NOT NULL CHECK (status IN (${inList(REFUND_STATUSES)})),
        reason       TEXT NOT NULL,
        approved_by  TEXT REFERENCES users(id),
        executed_at  TEXT,
        CHECK ((status = 'executed') = (executed_at IS NOT NULL))
      );
      CREATE INDEX idx_refunds_payment ON refunds(payment_id, status);
      CREATE TABLE tax_rules (${BASE_COLUMNS},
        region    TEXT NOT NULL,
        category  TEXT,
        rate_bps  INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 100000),
        inclusive INTEGER NOT NULL DEFAULT 0 CHECK (inclusive IN (0, 1)),
        active    INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
      );
      CREATE INDEX idx_tax_rules_region ON tax_rules(workspace_id, region, active);
      CREATE TABLE tax_exemptions (${BASE_COLUMNS},
        contact_id      TEXT NOT NULL REFERENCES contacts(id),
        reason          TEXT NOT NULL,
        certificate_ref TEXT,
        valid_to        TEXT,
        UNIQUE (workspace_id, contact_id)
      );
    `)
  },
}

export default migration010
