/* WaffleMC - small, dependency-free site scripts. */
(function () {
  "use strict";

  var prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------------------
     Copy server IP
     --------------------------------------------------------------------- */
  var liveRegion = null;

  function announce(message) {
    if (!liveRegion) {
      liveRegion = document.createElement("p");
      liveRegion.className = "sr-only";
      liveRegion.setAttribute("role", "status");
      liveRegion.setAttribute("aria-live", "polite");
      document.body.appendChild(liveRegion);
    }
    liveRegion.textContent = "";
    window.setTimeout(function () {
      liveRegion.textContent = message;
    }, 50);
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        /* Fall through to the legacy path. */
      }
    }

    var field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.top = "-1000px";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();

    try {
      return document.execCommand("copy");
    } catch (error) {
      return false;
    } finally {
      field.remove();
    }
  }

  document.querySelectorAll("[data-copy-ip]").forEach(function (button) {
    var resetTimer = null;

    button.addEventListener("click", async function () {
      var value = button.getAttribute("data-copy-ip");
      var copied = await copyText(value);
      if (!copied) {
        announce("Could not copy automatically. The server IP is " + value + ".");
        return;
      }

      var label = button.querySelector("[data-copy-label]");
      var originalLabel = label ? label.textContent : null;

      button.classList.add("is-copied");
      if (label) label.textContent = "Copied";

      announce("Server IP " + value + " copied to clipboard.");

      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(function () {
        button.classList.remove("is-copied");
        if (label && originalLabel !== null) label.textContent = originalLabel;
      }, 2000);
    });
  });

  /* ---------------------------------------------------------------------
     Header: shadow on scroll + mobile menu
     --------------------------------------------------------------------- */
  var header = document.querySelector("[data-header]");
  var menuToggle = document.querySelector("[data-menu-toggle]");

  function closeMenu() {
    if (!header || !menuToggle || !header.classList.contains("nav-open")) return;
    header.classList.remove("nav-open");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Open menu");
  }

  if (header) {
    var updateHeader = function () {
      header.classList.toggle("is-scrolled", window.scrollY > 24);
    };
    updateHeader();
    window.addEventListener("scroll", updateHeader, { passive: true });
  }

  if (header && menuToggle) {
    menuToggle.addEventListener("click", function () {
      var isOpen = header.classList.toggle("nav-open");
      menuToggle.setAttribute("aria-expanded", String(isOpen));
      menuToggle.setAttribute("aria-label", isOpen ? "Close menu" : "Open menu");
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeMenu();
    });

    document.addEventListener("click", function (event) {
      if (header.classList.contains("nav-open") && !header.contains(event.target)) {
        closeMenu();
      }
    });

    header.querySelectorAll(".primary-nav a").forEach(function (link) {
      link.addEventListener("click", closeMenu);
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth > 860) closeMenu();
    });
  }

  /* ---------------------------------------------------------------------
     Rank purchase dialog
     Add data-checkout-url="https://..." to a purchase button to send
     players straight to a checkout page instead.
     --------------------------------------------------------------------- */
  var dialog = document.getElementById("purchase-dialog");

  if (dialog) {
    var dialogRank = dialog.querySelector("[data-dialog-rank]");
    var dialogPrice = dialog.querySelector("[data-dialog-price]");
    var dialogIcon = dialog.querySelector("[data-dialog-icon]");

    document.querySelectorAll("[data-purchase]").forEach(function (button) {
      button.addEventListener("click", function () {
        var checkoutUrl = button.getAttribute("data-checkout-url");
        if (checkoutUrl) {
          window.location.href = checkoutUrl;
          return;
        }

        var card = button.closest(".rank-card");
        var cardIcon = card ? card.querySelector(".rank-icon") : null;

        if (dialogRank) dialogRank.textContent = button.getAttribute("data-rank") || "Rank";
        if (dialogPrice) dialogPrice.textContent = "$" + (button.getAttribute("data-price") || "0");
        if (dialogIcon && cardIcon) dialogIcon.innerHTML = cardIcon.innerHTML;

        dialog.showModal();
      });
    });

    dialog.querySelectorAll("[data-dialog-close]").forEach(function (button) {
      button.addEventListener("click", function () {
        dialog.close();
      });
    });

    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) dialog.close();
    });
  }

  /* ---------------------------------------------------------------------
     Subtle reveal-on-scroll (content stays visible without JS)
     --------------------------------------------------------------------- */
  var revealItems = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
  var autoReveal = document.querySelectorAll(
    ".section-head, .intro-copy, .fact-list, .cta-band, .about-copy, .about-card, .rules-nav, .store-notice, .store-footnote, .rules-updated"
  );

  autoReveal.forEach(function (item) {
    if (revealItems.indexOf(item) === -1) revealItems.push(item);
  });

  if (revealItems.length && "IntersectionObserver" in window && !prefersReducedMotion) {
    /* Stagger repeated cards a little so grids enter naturally, never late. */
    revealItems.forEach(function (item) {
      if (!item.hasAttribute("data-reveal") || !item.parentElement) return;
      var peers = Array.prototype.filter.call(item.parentElement.children, function (child) {
        return child.hasAttribute("data-reveal");
      });
      var index = peers.indexOf(item);
      if (index > 0) item.style.setProperty("--reveal-delay", Math.min(index, 5) * 70 + "ms");
    });

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            var target = entry.target;
            target.classList.add("is-visible");
            observer.unobserve(target);
            /* Drop the reveal helper once settled so cards fall back to their own hover transitions. */
            window.setTimeout(function () {
              if (!target.classList.contains("is-visible")) return;
              target.classList.remove("reveal", "is-visible");
              target.style.removeProperty("--reveal-delay");
            }, 1150);
          }
        });
      },
      { rootMargin: "0px 0px -40px 0px", threshold: 0.1 }
    );

    revealItems.forEach(function (item) {
      item.classList.add("reveal");
      observer.observe(item);
    });
  }

  /* ---------------------------------------------------------------------
     Footer year
     --------------------------------------------------------------------- */
  var year = String(new Date().getFullYear());
  document.querySelectorAll("[data-year]").forEach(function (node) {
    node.textContent = year;
  });
})();
