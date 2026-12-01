const menuToggle = document.getElementById("menuToggle");
const mainMenu = document.getElementById("mainMenu");
const historyBody = document.getElementById("transactionHistory");
const historyFilter = document.getElementById("historyFilter");
const historyMessage = document.getElementById("historyMessage");
const depositPaymentMethod = document.getElementById("depositPaymentMethod");
const depositGuidance = document.getElementById("depositGuidance");
const depositMessage = document.getElementById("depositMessage");
const withdrawMessage = document.getElementById("withdrawMessage");
const profileForm = document.getElementById("profileForm");
const profileName = document.getElementById("profileName");
const profileEmail = document.getElementById("profileEmail");
const profilePhone = document.getElementById("profilePhone");
const profileMessage = document.getElementById("profileMessage");
const headerUserName = document.getElementById("headerUserName");
const phoneFormatPattern = /^(?:0\d{9}|\+?256\d{9})$/;

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        credentials: "same-origin",
        ...options,
        headers: {
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...(options.headers || {})
        }
    });
    const text = await response.text();
    let result = {};
    if (text) {
        try {
            result = JSON.parse(text);
        } catch (_error) {
            throw new Error("The server returned an invalid response.");
        }
    }
    if (response.status === 405) {
        const error = new Error(
            "The payment API is not available at this address. Start the Node server with " +
            "'npm.cmd start' and open http://localhost:3000."
        );
        error.status = response.status;
        throw error;
    }
    if (!response.ok) {
        const error = new Error(result.error || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
    }
    return result;
}

function normalizePhoneNumber(phoneNumber) {
    const normalized = phoneNumber.replace(/[\s()-]/g, "");
    if (!phoneFormatPattern.test(normalized)) {
        return null;
    }
    return normalized.startsWith("0") ? `+256${normalized.slice(1)}` : `+${normalized.replace(/^\+/, "")}`;
}

function formatUGX(amount) {
    return `UGX ${Number(amount || 0).toLocaleString()}`;
}

function setMessage(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle("error", isError);
}

async function loadProfile() {
    const { user } = await apiRequest("/api/profile");
    profileName.value = user.name;
    profileEmail.value = user.email;
    profilePhone.value = user.phoneNumber || "";
    headerUserName.textContent = user.name;
}

async function loadSummary() {
    const summary = await apiRequest("/api/summary");
    document.getElementById("balance").textContent = formatUGX(summary.balance);
    document.getElementById("totalDeposits").textContent = formatUGX(summary.deposits);
    document.getElementById("totalWithdrawals").textContent = formatUGX(summary.withdrawals);
    document.getElementById("pendingWithdrawals").textContent = formatUGX(summary.pendingWithdrawals);
}

async function loadTransactionHistory() {
    const type = historyFilter.value;
    const { transactions } = await apiRequest(`/api/transactions?type=${encodeURIComponent(type)}`);
    historyBody.replaceChildren();

    if (transactions.length === 0) {
        const row = historyBody.insertRow();
        const cell = row.insertCell();
        cell.colSpan = 6;
        cell.className = "empty-history";
        cell.textContent = "No transactions to show.";
        return;
    }

    transactions.forEach(transaction => {
        const row = historyBody.insertRow();
        row.insertCell().textContent = new Date(transaction.createdAt).toLocaleString();
        row.insertCell().textContent = transaction.type;
        row.insertCell().textContent = transaction.paymentMethod;
        row.insertCell().textContent = transaction.phoneNumber;
        row.insertCell().textContent = formatUGX(transaction.amount);

        const statusCell = row.insertCell();
        const status = document.createElement("span");
        status.className = "transaction-status";
        status.textContent = transaction.status;
        statusCell.appendChild(status);
    });
}

async function refreshDashboard() {
    try {
        await Promise.all([loadSummary(), loadTransactionHistory()]);
        historyMessage.textContent = "";
    } catch (error) {
        console.error("Unable to refresh dashboard:", error);
        setMessage(historyMessage, error.message, true);
    }
}

async function pollMobileMoneyStatus(paymentMethod, reference) {
    for (let attempt = 0; attempt < 24; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        try {
            const result = await apiRequest(
                `/api/mobile-money/status/${encodeURIComponent(paymentMethod)}/${encodeURIComponent(reference)}`
            );
            if (result.status === "COMPLETED") {
                setMessage(depositMessage, `Payment confirmed. Reference: ${reference}`);
                await refreshDashboard();
                return;
            }
            if (result.status === "FAILED") {
                setMessage(depositMessage, `Payment failed or was declined. Reference: ${reference}`, true);
                await refreshDashboard();
                return;
            }
        } catch (error) {
            console.error("Mobile Money status check failed:", error);
        }
    }
    setMessage(depositMessage, `Payment is still pending. Verify reference: ${reference}`);
}

menuToggle.addEventListener("click", function() {
    const isExpanded = menuToggle.getAttribute("aria-expanded") === "true";
    mainMenu.hidden = isExpanded;
    menuToggle.setAttribute("aria-expanded", String(!isExpanded));
    document.body.classList.toggle("menu-closed", isExpanded);
});

historyFilter.addEventListener("change", function() {
    loadTransactionHistory().catch(error => setMessage(historyMessage, error.message, true));
});

profileForm.addEventListener("submit", async function(event) {
    event.preventDefault();
    setMessage(profileMessage, "");

    const name = profileName.value.trim();
    const enteredPhone = profilePhone.value.trim();
    const phoneNumber = enteredPhone ? normalizePhoneNumber(enteredPhone) : "";
    if (!name || (enteredPhone && !phoneNumber)) {
        setMessage(profileMessage, "Enter your name and a valid Ugandan phone number.", true);
        return;
    }

    try {
        const { user } = await apiRequest("/api/profile", {
            method: "PATCH",
            body: JSON.stringify({ name, phoneNumber })
        });
        profilePhone.value = user.phoneNumber || "";
        headerUserName.textContent = user.name;
        setMessage(profileMessage, "Profile updated.");
    } catch (error) {
        setMessage(profileMessage, error.message, true);
    }
});

document.getElementById("depositForm").addEventListener("submit", async function(event) {
    event.preventDefault();
    const amountUgx = Number(document.getElementById("depositAmount").value);
    const provider = depositPaymentMethod.value;
    const phoneNumber = normalizePhoneNumber(document.getElementById("depositPhone").value);
    const submitButton = document.getElementById("depositSubmit");
    setMessage(depositMessage, "");
    if (!Number.isSafeInteger(amountUgx) || amountUgx < 10000 || !provider || !phoneNumber) {
        setMessage(depositMessage, "Choose a provider, enter at least UGX 10,000, and provide a valid Ugandan phone number.", true);
        return;
    }

    submitButton.disabled = true;
    try {
        const request = await apiRequest("/api/mobile-money/request", {
            method: "POST",
            body: JSON.stringify({ provider, amountUgx, phoneNumber })
        });
        this.reset();
        depositGuidance.textContent = "Select a payment method to see its instructions.";
        setMessage(
            depositMessage,
            `${request.message} Reference: ${request.reference}` +
            (request.alertSent ? " Admin SMS sent." : ` Admin SMS alert failed: ${request.alertWarning || "unknown error"}`)
        );
        await refreshDashboard();
        pollMobileMoneyStatus(provider, request.reference);
    } catch (error) {
        setMessage(depositMessage, error.message, true);
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("withdrawForm").addEventListener("submit", async function(event) {
    event.preventDefault();
    const amountUgx = Number(document.getElementById("withdrawAmount").value);
    const provider = document.getElementById("withdrawPaymentMethod").value;
    const phoneNumber = normalizePhoneNumber(document.getElementById("withdrawPhone").value);
    const submitButton = this.querySelector('button[type="submit"]');
    setMessage(withdrawMessage, "");
    if (!Number.isSafeInteger(amountUgx) || amountUgx < 5000 || !provider || !phoneNumber) {
        setMessage(withdrawMessage, "Choose a provider, enter at least UGX 5,000, and provide a valid Ugandan phone number.", true);
        return;
    }

    submitButton.disabled = true;
    try {
        const request = await apiRequest("/api/withdrawal/request", {
            method: "POST",
            body: JSON.stringify({ provider, amountUgx, phoneNumber })
        });
        this.reset();
        setMessage(
            withdrawMessage,
            `${request.message} Reference: ${request.reference}` +
            (request.alertSent ? " Admin SMS sent." : ` Admin SMS alert failed: ${request.alertWarning || "unknown error"}`)
        );
        await refreshDashboard();
    } catch (error) {
        setMessage(withdrawMessage, error.message, true);
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("logoutButton").addEventListener("click", async function() {
    try {
        await apiRequest("/api/auth/logout", { method: "POST" });
    } catch (error) {
        console.error("Logout failed:", error);
    } finally {
        window.location.replace("index.html");
    }
});

async function initializeDashboard() {
    try {
        const { user } = await apiRequest("/api/auth/me");
        headerUserName.textContent = user.name;
        await Promise.all([loadProfile(), refreshDashboard()]);
    } catch (error) {
        if (error.status === 401) {
            window.location.replace("index.html");
            return;
        }
        console.error("Dashboard initialization failed:", error);
        setMessage(historyMessage, error.message, true);
    }
}

initializeDashboard();
