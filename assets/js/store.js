/* WaffleMC store checkout flow. Progressive enhancement: the dialog still
   shows rank details when the backend is unavailable. */
(function () {
  "use strict";

  var dialog = document.getElementById("purchase-dialog");
  var form = document.getElementById("purchase-form");
  if (!dialog || !form) return;

  var usernameInput = document.getElementById("mc-username");
  var errorBox = form.querySelector("[data-dialog-error]");
  var pkrNote = form.querySelector("[data-dialog-pkr]");
  var submit = form.querySelector("[data-checkout-submit]");
  var rankKey = null;
  var rate = null;
  var ratePromise = null;

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function loadRate() {
    if (ratePromise) return ratePromise;
    ratePromise = fetch("/api/exchange-rate", { headers: { Accept: "application/json" } })
      .then(function (response) { return response.ok ? response.json() : Promise.reject(new Error("rate")); })
      .then(function (data) { rate = Number(data.usdToPkr) || null; })
      .catch(function () { rate = null; });
    return ratePromise;
  }

  function updateConversionNote() {
    if (!pkrNote) return;
    var priceNode = document.querySelector("[data-dialog-price]");
    var usd = parseFloat(String(priceNode ? priceNode.textContent : "").replace(/[^0-9.]/g, "")) || 0;
    if (rate && usd) {
      pkrNote.textContent = "Approx. PKR " + Math.round(usd * rate).toLocaleString("en-PK") +
        " at checkout (" + rate.toFixed(2) + " PKR per USD)";
    } else {
      pkrNote.textContent = "Prices are in USD. You are charged in PKR at checkout.";
    }
  }

  document.querySelectorAll("[data-purchase]").forEach(function (button) {
    button.addEventListener("click", function () {
      rankKey = button.getAttribute("data-rank-key") || null;
      if (errorBox) errorBox.hidden = true;
      loadRate().then(updateConversionNote);
    }, true);
  });

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (errorBox) errorBox.hidden = true;

    var username = usernameInput.value.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) {
      showError("Enter a valid Minecraft username (3-16 letters, numbers or underscore).");
      usernameInput.focus();
      return;
    }
    if (!rankKey) {
      showError("Choose a rank first.");
      return;
    }
    var methodInput = form.querySelector('input[name="method"]:checked');
    var method = methodInput ? methodInput.value : "easypaisa";

    submit.disabled = true;
    submit.textContent = "Starting checkout...";
    try {
      var response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ rank: rankKey, minecraftUsername: username, paymentMethod: method })
      });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.error || "Checkout could not be started.");
      if (!data.checkoutUrl) throw new Error("Checkout link was missing. Please try again.");
      window.location.href = data.checkoutUrl;
    } catch (error) {
      showError(error.message || "Checkout is unavailable right now. Please try again later.");
    } finally {
      submit.disabled = false;
      submit.textContent = "Continue to payment";
    }
  });
})();
