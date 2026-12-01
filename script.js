const loginTab = document.getElementById("loginTab");
const signupTab = document.getElementById("signupTab");

const loginForm = document.getElementById("loginForm");
const signupForm = document.getElementById("signupForm");
const loginMessage = document.getElementById("loginMessage");
const signupMessage = document.getElementById("signupMessage");
const loginSubmit = document.getElementById("loginSubmit");
const signupSubmit = signupForm.querySelector('button[type="submit"]');

function showMessage(element, message) {
    element.textContent = message;
}

async function apiRequest(url, data) {
    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(data)
        });
    } catch (_error) {
        throw new Error(
            "The account server is unavailable. Start the app with npm.cmd start and open http://localhost:3000."
        );
    }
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
        throw new Error(
            "The account API is not available on this host. Deploy the app as a Render Node web service " +
            "using render.yaml, or run npm.cmd start with DATABASE_URL and SESSION_SECRET configured. " +
            "Open the Node service URL, not a static-site or Live Server URL."
        );
    }
    if (!response.ok) {
        throw new Error(result.error || `Request failed (${response.status}).`);
    }
    return result;
}

loginTab.addEventListener("click", function () {
    loginForm.classList.remove("hidden");
    signupForm.classList.add("hidden");

    loginTab.classList.add("active");
    signupTab.classList.remove("active");
    loginTab.setAttribute("aria-selected", "true");
    signupTab.setAttribute("aria-selected", "false");
    loginForm.elements.email.focus();
});

signupTab.addEventListener("click", function () {
    signupForm.classList.remove("hidden");
    loginForm.classList.add("hidden");

    signupTab.classList.add("active");
    loginTab.classList.remove("active");
    signupTab.setAttribute("aria-selected", "true");
    loginTab.setAttribute("aria-selected", "false");
    signupForm.elements.name.focus();
});
loginForm.addEventListener("submit", async function(event) {
    event.preventDefault();

    showMessage(loginMessage, "");
    const email = loginForm.elements.email.value.trim().toLowerCase();
    const password = loginForm.elements.password.value;
    if (!email || !password) {
        showMessage(loginMessage, "Enter both your email address and password.");
        return;
    }

    loginSubmit.disabled = true;
    loginSubmit.textContent = "LOGGING IN...";
    try {
        await apiRequest("/api/auth/login", { email, password });
        window.location.href = "dashboard.html";
    } catch (error) {
        console.error("Login failed:", error);
        showMessage(loginMessage, error.message || "Unable to log in. Please try again.");
    } finally {
        loginSubmit.disabled = false;
        loginSubmit.textContent = "LOGIN";
    }
});

signupForm.addEventListener("submit", async function(event) {
    event.preventDefault();

    showMessage(signupMessage, "");
    const name = signupForm.elements.name.value.trim();
    const email = signupForm.elements.email.value.trim().toLowerCase();
    const password = signupForm.elements.password.value;
    const confirmPassword = signupForm.elements.confirmPassword.value;

    if (password.length < 12) {
        showMessage(signupMessage, "Password must be at least 12 characters.");
        return;
    }
    if (password !== confirmPassword) {
        showMessage(signupMessage, "Passwords do not match.");
        return;
    }

    signupSubmit.disabled = true;
    signupSubmit.textContent = "CREATING ACCOUNT...";
    try {
        await apiRequest("/api/auth/signup", { name, email, password });
        signupForm.reset();
        window.location.href = "dashboard.html";
    } catch (error) {
        console.error("Account creation failed:", error);
        showMessage(signupMessage, error.message || "Unable to create the account.");
    } finally {
        signupSubmit.disabled = false;
        signupSubmit.textContent = "CREATE ACCOUNT";
    }
});