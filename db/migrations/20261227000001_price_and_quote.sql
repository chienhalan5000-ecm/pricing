-- migrate:up
-- Amounts are in minor units of the currency. The buyer never sees cost_amount.
CREATE TABLE public.price (
    sku_id      uuid        PRIMARY KEY,
    shop_id     uuid        NOT NULL,
    amount      bigint      NOT NULL CHECK (amount > 0),
    cost_amount bigint      NOT NULL CHECK (cost_amount >= 0),
    currency    char(3)     NOT NULL,
    version     bigint      NOT NULL CHECK (version > 0)
);

CREATE TABLE public.quote (
    id           uuid        PRIMARY KEY,
    buyer_id     uuid        NOT NULL,
    request_key  uuid        NOT NULL,
    sku_id       uuid        NOT NULL REFERENCES public.price (sku_id),
    quantity     integer     NOT NULL CHECK (quantity > 0),
    unit_amount  bigint      NOT NULL CHECK (unit_amount > 0),
    total_amount bigint      NOT NULL,
    currency     char(3)     NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (buyer_id, request_key) -- a repeated request finds its quote
);

-- migrate:down
DROP TABLE public.quote;
DROP TABLE public.price;
