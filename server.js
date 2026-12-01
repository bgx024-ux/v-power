require("dotenv").config();

const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const session = require("express-session");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const PgSession = require("connect-pg-simple")(session);

const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET;
if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required. Set it in the server environment.");
}
if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === "disable"
        ? false
        : process.env.DATABASE_SSL === "require" || isProduction
            ? { rejectUnauthorized: true }
            : false,
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

const app = express();
app.disable("x-powered-by");
if (isProduction) {
    app.set("trust proxy", 1);
}
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.use(session({
    name: "vpower.sid",
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    store: new PgSession({
        pool,
        tableName: "user_sessions",
        createTableIfMissing: true
    }),
    cookie: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        maxAge: 1000 * 60 * 60 * 24
    }
}));

app.use((request, response, next) => {
    if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) {
        const origin = request.get("origin");
        if (origin) {
            try {
                if (new URL(origin).host !== request.get("host")) {
                    return response.status(403).json({ error: "Cross-origin requests are not allowed." });
                }
            } catch (_error) {
                return response.status(403).json({ error: "Invalid request origin." });
            }
        }
    }
    return next();
});

app.use((error, _request, response, next) => {
    if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
        return response.status(400).json({ error: "The request body is invalid." });
    }
    return next(error);
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Try again in 15 minutes." }
});
const paymentLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many payment requests. Try again later." }
});

const mtn = {
    subscriptionKey: process.env.MTN_SUBSCRIPTION_KEY,
    apiUser: process.env.MTN_API_USER,
    apiKey: process.env.MTN_API_KEY,
    baseUrl: process.env.MTN_ENV === "sandbox"
        ? "https://sandbox.momodeveloper.mtn.com"
        : "https://proxy.momoapi.mtn.com"
};
const airtel = {
    clientId: process.env.AIRTEL_CLIENT_ID,
    clientSecret: process.env.AIRTEL_CLIENT_SECRET,
    baseUrl: process.env.AIRTEL_ENV === "sandbox"
        ? "https://openapiuat.airtel.africa"
        : "https://openapi.airtel.africa"
};
const supportedProviders = ["MTN Mobile Money", "Airtel Money"];

function asyncRoute(handler) {
    return (request, response, next) => {
        Promise.resolve(handler(request, response, next)).catch(next);
    };
}

function requireAuth(request, response, next) {
    if (!request.session.userId) {
        return response.status(401).json({ error: "Please sign in to continue." });
    }
    return next();
}

function normalizeMsisdn(value) {
    const digits = String(value || "").replace(/[\s()+-]/g, "");
    if (/^0\d{9}$/.test(digits)) {
        return "256" + digits.slice(1);
    }
    return /^256\d{9}$/.test(digits) ? digits : null;
}

function validatePaymentRequest(body, minAmount) {
    const amount = Number(body.amountUgx);
    const provider = String(body.provider || "");
    const phoneNumber = normalizeMsisdn(body.phoneNumber);
    if (!supportedProviders.includes(provider)) {
        return { error: "Choose MTN or Airtel Mobile Money." };
    }
    if (!Number.isSafeInteger(amount) || amount < minAmount || amount > 1000000000) {
        return { error: `Enter a whole UGX amount from ${minAmount.toLocaleString()} to 1,000,000,000.` };
    }
    if (!phoneNumber) {
        return { error: "Enter a valid Ugandan mobile number." };
    }
    return { amount, provider, phoneNumber };
}

async function sendAdminSms(message) {
    const username = process.env.AT_USERNAME;
    const apiKey = process.env.AT_API_KEY;
    if (!username || !apiKey) {
        return { sent: false, error: "Africa's Talking is not configured on the server." };
    }

    const body = new URLSearchParams({
        username,
        to: "+256705506423",
        message
    });
    if (process.env.AT_SENDER_ID) {
        body.set("from", process.env.AT_SENDER_ID);
    }
    const result = await fetch("https://api.africastalking.com/version1/messaging", {
        method: "POST",
        headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            apiKey
        },
        body
    });
    const data = await result.json().catch(() => ({}));
    const recipients = data.SMSMessageData?.Recipients || [];
    const sent = result.ok && recipients.some(recipient =>
        [100, 101, 102].includes(Number(recipient.statusCode))
    );
    if (!sent) {
        console.error("Africa's Talking did not accept the admin alert.", {
            httpStatus: result.status,
            providerMessage: data.SMSMessageData?.Message
        });
        return { sent: false, error: "Africa's Talking did not accept the alert SMS." };
    }
    return { sent: true };
}

async function alertAdmin({ type, amount, provider, phoneNumber, reference }) {
    try {
        const message =
            `V POWER ${type}: UGX ${amount.toLocaleString()} via ${provider}. ` +
            `Customer: ${phoneNumber}. Ref: ${reference}`;
        return await sendAdminSms(message);
    } catch (error) {
        console.error("Unable to send admin SMS alert:", error.message);
        return { sent: false, error: "Unable to send the alert SMS." };
    }
}

async function mtnToken() {
    if (!mtn.subscriptionKey || !mtn.apiUser || !mtn.apiKey) {
        throw new Error("MTN Mobile Money credentials are not configured.");
    }
    const credentials = Buffer.from(`${mtn.apiUser}:${mtn.apiKey}`).toString("base64");
    const response = await fetch(`${mtn.baseUrl}/collection/token/`, {
        method: "POST",
        headers: {
            Authorization: `Basic ${credentials}`,
            "Ocp-Apim-Subscription-Key": mtn.subscriptionKey
        }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
        throw new Error(data.message || "MTN authentication failed.");
    }
    return data.access_token;
}

async function requestMtnCollection({ amount, phoneNumber, reference }) {
    const token = await mtnToken();
    const result = await fetch(`${mtn.baseUrl}/collection/v1_0/requesttopay`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "X-Reference-Id": reference,
            "X-Target-Environment": process.env.MTN_ENV === "sandbox" ? "sandbox" : "live",
            "Ocp-Apim-Subscription-Key": mtn.subscriptionKey,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            amount: String(amount),
            currency: "UGX",
            externalId: reference,
            payer: { partyIdType: "MSISDN", partyId: phoneNumber },
            payerMessage: "V POWER deposit",
            payeeNote: "V POWER account deposit"
        })
    });
    if (![200, 202].includes(result.status)) {
        const data = await result.json().catch(() => ({}));
        throw new Error(data.message || "MTN could not initiate the payment request.");
    }
}

async function airtelToken() {
    if (!airtel.clientId || !airtel.clientSecret) {
        throw new Error("Airtel Money credentials are not configured.");
    }
    const response = await fetch(`${airtel.baseUrl}/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            client_id: airtel.clientId,
            client_secret: airtel.clientSecret,
            grant_type: "client_credentials"
        })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
        throw new Error(data.message || "Airtel authentication failed.");
    }
    return data.access_token;
}

async function requestAirtelCollection({ amount, phoneNumber, reference }) {
    const token = await airtelToken();
    const result = await fetch(`${airtel.baseUrl}/merchant/v1/payments/`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "X-Country": "UG",
            "X-Currency": "UGX",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            reference,
            subscriber: { country: "UG", currency: "UGX", msisdn: phoneNumber },
            transaction: {
                amount,
                country: "UG",
                currency: "UGX",
                id: reference
            }
        })
    });
    const data = await result.json().catch(() => ({}));
    if (![200, 201, 202].includes(result.status) || data.status?.success === false) {
        throw new Error(data.message || "Airtel could not initiate the payment request.");
    }
}

async function fetchProviderStatus(provider, reference) {
    if (provider === "MTN Mobile Money") {
        const token = await mtnToken();
        const response = await fetch(
            `${mtn.baseUrl}/collection/v1_0/requesttopay/${encodeURIComponent(reference)}`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "X-Target-Environment": process.env.MTN_ENV === "sandbox" ? "sandbox" : "live",
                    "Ocp-Apim-Subscription-Key": mtn.subscriptionKey
                }
            }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.message || "Unable to check MTN payment status.");
        }
        return data.status === "SUCCESSFUL"
            ? "COMPLETED"
            : data.status === "FAILED"
                ? "FAILED"
                : "PENDING";
    }

    const token = await airtelToken();
    const response = await fetch(
        `${airtel.baseUrl}/standard/v1/payments/${encodeURIComponent(reference)}`,
        { headers: { Authorization: `Bearer ${token}` } }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.message || "Unable to check Airtel payment status.");
    }
    const status = String(data.data?.transaction?.status || data.status?.code || "").toUpperCase();
    return status.includes("SUCCESS") || status === "TS"
        ? "COMPLETED"
        : status.includes("FAIL") || status.includes("REJECT")
            ? "FAILED"
            : "PENDING";
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        phoneNumber: user.phone_number || ""
    };
}

app.get("/api/health", asyncRoute(async (_request, response) => {
    await pool.query("SELECT 1");
    response.json({ status: "ok" });
}));

app.post("/api/auth/signup", authLimiter, asyncRoute(async (request, response) => {
    const name = String(request.body.name || "").trim();
    const email = String(request.body.email || "").trim().toLowerCase();
    const password = String(request.body.password || "");
    if (name.length < 2 || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return response.status(400).json({ error: "Enter a valid name and email address." });
    }
    if (password.length < 12 || password.length > 128) {
        return response.status(400).json({ error: "Password must be 12 to 128 characters long." });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    let result;
    try {
        result = await pool.query(
            "INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email, phone_number",
            [name, email, passwordHash]
        );
    } catch (error) {
        if (error.code === "23505") {
            return response.status(409).json({ error: "An account with this email already exists." });
        }
        throw error;
    }

    await new Promise((resolve, reject) => {
        request.session.regenerate(error => error ? reject(error) : resolve());
    });
    request.session.userId = result.rows[0].id;
    await new Promise((resolve, reject) => {
        request.session.save(error => error ? reject(error) : resolve());
    });
    response.status(201).json({ user: publicUser(result.rows[0]) });
}));

app.post("/api/auth/login", authLimiter, asyncRoute(async (request, response) => {
    const email = String(request.body.email || "").trim().toLowerCase();
    const password = String(request.body.password || "");
    const result = await pool.query(
        "SELECT id, name, email, phone_number, password_hash FROM users WHERE email = $1",
        [email]
    );
    const user = result.rows[0];
    if (!user || !await bcrypt.compare(password, user.password_hash)) {
        return response.status(401).json({ error: "Email or password is incorrect." });
    }

    await new Promise((resolve, reject) => {
        request.session.regenerate(error => error ? reject(error) : resolve());
    });
    request.session.userId = user.id;
    await new Promise((resolve, reject) => {
        request.session.save(error => error ? reject(error) : resolve());
    });
    response.json({ user: publicUser(user) });
}));

app.get("/api/auth/me", asyncRoute(async (request, response) => {
    if (!request.session.userId) {
        return response.status(401).json({ error: "Not signed in." });
    }
    const result = await pool.query(
        "SELECT id, name, email, phone_number FROM users WHERE id = $1",
        [request.session.userId]
    );
    if (!result.rows[0]) {
        request.session.destroy(() => {});
        return response.status(401).json({ error: "Account not found." });
    }
    response.json({ user: publicUser(result.rows[0]) });
}));

app.post("/api/auth/logout", requireAuth, asyncRoute(async (request, response) => {
    await new Promise((resolve, reject) => {
        request.session.destroy(error => error ? reject(error) : resolve());
    });
    response.clearCookie("vpower.sid", {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax"
    });
    response.json({ status: "ok" });
}));

app.get("/api/profile", requireAuth, asyncRoute(async (request, response) => {
    const result = await pool.query(
        "SELECT id, name, email, phone_number FROM users WHERE id = $1",
        [request.session.userId]
    );
    if (!result.rows[0]) {
        return response.status(404).json({ error: "Account not found." });
    }
    response.json({ user: publicUser(result.rows[0]) });
}));

app.patch("/api/profile", requireAuth, asyncRoute(async (request, response) => {
    const name = String(request.body.name || "").trim();
    const enteredPhone = String(request.body.phoneNumber || "").trim();
    const phoneNumber = enteredPhone ? normalizeMsisdn(enteredPhone) : null;
    if (name.length < 2 || name.length > 120 || (enteredPhone && !phoneNumber)) {
        return response.status(400).json({ error: "Enter a valid name and Ugandan phone number." });
    }
    const result = await pool.query(
        "UPDATE users SET name = $1, phone_number = $2 WHERE id = $3 RETURNING id, name, email, phone_number",
        [name, phoneNumber, request.session.userId]
    );
    response.json({ user: publicUser(result.rows[0]) });
}));

app.get("/api/transactions", requireAuth, asyncRoute(async (request, response) => {
    const type = String(request.query.type || "all");
    if (!["all", "Deposit", "Withdrawal"].includes(type)) {
        return response.status(400).json({ error: "Invalid transaction filter." });
    }
    const result = await pool.query(
        `SELECT id, type, provider, amount_ugx, phone_number, status, created_at
         FROM transactions
         WHERE user_id = $1 AND ($2 = 'all' OR type = CASE WHEN $2 = 'Deposit' THEN 'DEPOSIT' ELSE 'WITHDRAWAL' END)
         ORDER BY created_at DESC
         LIMIT 100`,
        [request.session.userId, type]
    );
    response.json({
        transactions: result.rows.map(transaction => ({
            id: transaction.id,
            type: transaction.type === "DEPOSIT" ? "Deposit" : "Withdrawal",
            paymentMethod: transaction.provider,
            amount: Number(transaction.amount_ugx),
            phoneNumber: transaction.phone_number,
            status: transaction.status,
            createdAt: transaction.created_at
        }))
    });
}));

app.get("/api/summary", requireAuth, asyncRoute(async (request, response) => {
    const result = await pool.query(
        `SELECT
            COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'DEPOSIT' AND status = 'COMPLETED'), 0) AS deposits,
            COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'WITHDRAWAL' AND status = 'COMPLETED'), 0) AS withdrawals,
            COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'WITHDRAWAL' AND status = 'PENDING'), 0) AS pending_withdrawals
         FROM transactions WHERE user_id = $1`,
        [request.session.userId]
    );
    const deposits = Number(result.rows[0].deposits);
    const withdrawals = Number(result.rows[0].withdrawals);
    const pendingWithdrawals = Number(result.rows[0].pending_withdrawals);
    response.json({
        balance: deposits - withdrawals - pendingWithdrawals,
        deposits,
        withdrawals,
        pendingWithdrawals
    });
}));

app.post("/api/mobile-money/request", requireAuth, paymentLimiter, asyncRoute(async (request, response) => {
    const validated = validatePaymentRequest(request.body, 10000);
    if (validated.error) {
        return response.status(400).json({ error: validated.error });
    }
    const { amount, provider, phoneNumber } = validated;
    const reference = crypto.randomUUID();
    await pool.query(
        `INSERT INTO transactions (id, user_id, type, provider, amount_ugx, phone_number, status)
         VALUES ($1, $2, 'DEPOSIT', $3, $4, $5, 'INITIATING')`,
        [reference, request.session.userId, provider, amount, phoneNumber]
    );

    try {
        const payment = { amount, phoneNumber, reference };
        if (provider === "MTN Mobile Money") {
            await requestMtnCollection(payment);
        } else {
            await requestAirtelCollection(payment);
        }
        await pool.query(
            "UPDATE transactions SET status = 'PENDING', updated_at = NOW() WHERE id = $1 AND user_id = $2",
            [reference, request.session.userId]
        );
        const alert = await alertAdmin({
            type: "deposit request",
            amount,
            provider,
            phoneNumber,
            reference
        });
        response.status(202).json({
            reference,
            status: "PENDING",
            message: `Approve the ${provider} request on your phone.`,
            alertSent: alert.sent,
            alertWarning: alert.sent ? undefined : alert.error
        });
    } catch (error) {
        await pool.query(
            "UPDATE transactions SET status = 'FAILED', updated_at = NOW() WHERE id = $1 AND user_id = $2",
            [reference, request.session.userId]
        );
        console.error("Mobile Money request failed:", error.message);
        response.status(502).json({ error: error.message || "Unable to request Mobile Money payment." });
    }
}));

app.post("/api/withdrawal/request", requireAuth, paymentLimiter, asyncRoute(async (request, response) => {
    const validated = validatePaymentRequest(request.body, 5000);
    if (validated.error) {
        return response.status(400).json({ error: validated.error });
    }
    const { amount, provider, phoneNumber } = validated;
    const reference = crypto.randomUUID();
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [request.session.userId]);
        const totals = await client.query(
            `SELECT
                COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'DEPOSIT' AND status = 'COMPLETED'), 0) AS deposits,
                COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'WITHDRAWAL' AND status = 'COMPLETED'), 0) AS withdrawals,
                COALESCE(SUM(amount_ugx) FILTER (WHERE type = 'WITHDRAWAL' AND status = 'PENDING'), 0) AS pending
             FROM transactions WHERE user_id = $1`,
            [request.session.userId]
        );
        const available = Number(totals.rows[0].deposits) -
            Number(totals.rows[0].withdrawals) -
            Number(totals.rows[0].pending);
        if (amount > available) {
            await client.query("ROLLBACK");
            return response.status(409).json({
                error: `Insufficient available balance. Available: UGX ${Math.max(available, 0).toLocaleString()}.`
            });
        }
        await client.query(
            `INSERT INTO transactions (id, user_id, type, provider, amount_ugx, phone_number, status)
             VALUES ($1, $2, 'WITHDRAWAL', $3, $4, $5, 'PENDING')`,
            [reference, request.session.userId, provider, amount, phoneNumber]
        );
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }

    const alert = await alertAdmin({
        type: "withdrawal request",
        amount,
        provider,
        phoneNumber,
        reference
    });
    response.status(202).json({
        reference,
        status: "PENDING",
        message: "Withdrawal request submitted. No payout has been processed.",
        alertSent: alert.sent,
        alertWarning: alert.sent ? undefined : alert.error
    });
}));

app.get("/api/mobile-money/status/:provider/:reference", requireAuth, asyncRoute(async (request, response) => {
    const provider = request.params.provider;
    const reference = request.params.reference;
    if (!supportedProviders.includes(provider)) {
        return response.status(400).json({ error: "Unsupported Mobile Money provider." });
    }
    const transactionResult = await pool.query(
        "SELECT id, status FROM transactions WHERE id = $1 AND user_id = $2 AND type = 'DEPOSIT' AND provider = $3",
        [reference, request.session.userId, provider]
    );
    if (!transactionResult.rows[0]) {
        return response.status(404).json({ error: "Deposit request not found." });
    }
    if (transactionResult.rows[0].status === "COMPLETED" || transactionResult.rows[0].status === "FAILED") {
        return response.json({ status: transactionResult.rows[0].status });
    }

    try {
        const status = await fetchProviderStatus(provider, reference);
        if (status === "COMPLETED" || status === "FAILED") {
            await pool.query(
                "UPDATE transactions SET status = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3",
                [status, reference, request.session.userId]
            );
        }
        response.json({ status });
    } catch (error) {
        console.error("Mobile Money status check failed:", error.message);
        response.status(502).json({ error: error.message || "Unable to check payment status." });
    }
}));

app.use("/api", (request, response) => {
    response.set("Allow", "GET, POST, PATCH");
    response.status(405).json({
        error: `The ${request.method} method is not supported for this API path.`
    });
});

const publicFiles = new Set([
    "/",
    "/index.html",
    "/style.css",
    "/script.js",
    "/dashboard.html",
    "/dashboard.css",
    "/dashboard.js"
]);
app.get("*", (request, response, next) => {
    if (!publicFiles.has(request.path)) {
        return next();
    }
    const fileName = request.path === "/" ? "index.html" : request.path.slice(1);
    response.sendFile(path.join(__dirname, fileName));
});

app.use((error, _request, response, _next) => {
    console.error("Request failed:", error.message);
    if (response.headersSent) {
        return;
    }
    response.status(500).json({ error: "An internal server error occurred." });
});

async function start() {
    const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
    await pool.query(schema);
    const port = Number(process.env.PORT || "3000");
    app.listen(port, () => {
        console.log(`V POWER server listening on port ${port}.`);
    });
}

start().catch(error => {
    console.error("Server startup failed:", error.message);
    process.exitCode = 1;
});
