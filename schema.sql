CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash VARCHAR(100) NOT NULL,
    phone_number VARCHAR(16),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transactions (
    id UUID PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    type VARCHAR(16) NOT NULL CHECK (type IN ('DEPOSIT', 'WITHDRAWAL')),
    provider VARCHAR(32) NOT NULL CHECK (provider IN ('MTN Mobile Money', 'Airtel Money')),
    amount_ugx BIGINT NOT NULL CHECK (amount_ugx > 0),
    phone_number VARCHAR(16) NOT NULL,
    status VARCHAR(16) NOT NULL CHECK (status IN ('INITIATING', 'PENDING', 'COMPLETED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS transactions_user_created_idx
    ON transactions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS transactions_status_idx
    ON transactions (status);
