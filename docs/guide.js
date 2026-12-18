// User guide pages: the sidebar's filter, the "On this page" list, heading links and full-size pictures.
(function () {
  var side = document.querySelector(".gd-side");
  var main = document.querySelector(".gd-main");

  // Sidebar: always open on a wide screen, a menu to open on a narrow one.
  if (side) {
    var wide = window.matchMedia("(min-width: 861px)");
    var fit = function () { side.open = wide.matches; };
    fit();
    wide.addEventListener("change", fit);
  }

  // Filter the pages by their title and their keywords (data-k): "fibonacci" finds Drawing tools.
  var input = document.querySelector(".gd-search input");
  if (input && side) {
    var empty = side.querySelector(".gd-empty");
    input.addEventListener("input", function () {
      var words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      var shown = 0;
      side.querySelectorAll(".gd-group").forEach(function (group) {
        var any = false;
        group.querySelectorAll("a").forEach(function (a) {
          var text = (a.textContent + " " + (a.getAttribute("data-k") || "")).toLowerCase();
          var hit = words.every(function (w) { return text.indexOf(w) >= 0; });
          a.hidden = !hit;
          if (hit) any = true;
        });
        group.hidden = !any;
        if (any) shown++;
      });
      if (empty) empty.hidden = shown > 0;
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var first = side.querySelector(".gd-group a:not([hidden])");
        if (first) window.location.href = first.href;
      }
      if (e.key === "Escape") { input.value = ""; input.dispatchEvent(new Event("input")); }
    });
    // "/" goes to the filter, as on most documentation sites.
    document.addEventListener("keydown", function (e) {
      if (e.key === "/" && document.activeElement !== input && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (!side.open) side.open = true;
        input.focus();
      }
    });
  }

  if (!main) return;

  // A link on each section heading, to share it.
  var heads = Array.prototype.slice.call(main.querySelectorAll("h2[id], h3[id]"));
  heads.forEach(function (h) {
    var a = document.createElement("a");
    a.className = "heading-anchor";
    a.href = "#" + h.id;
    a.textContent = "#";
    a.setAttribute("aria-label", "Link to this section");
    h.appendChild(a);
  });

  // On this page: the page's sections, the one being read marked.
  var toc = document.querySelector(".gd-toc ol");
  if (toc && heads.length) {
    var links = {};
    heads.forEach(function (h) {
      var li = document.createElement("li");
      if (h.tagName === "H3") li.className = "is-sub";
      var a = document.createElement("a");
      a.href = "#" + h.id;
      a.textContent = h.firstChild.textContent.trim();
      li.appendChild(a);
      toc.appendChild(li);
      links[h.id] = a;
    });
    var current = null;
    var mark = function () {
      var y = window.innerHeight * 0.3;
      var pick = heads[0];
      heads.forEach(function (h) { if (h.getBoundingClientRect().top < y) pick = h; });
      if (current) current.classList.remove("is-active");
      current = links[pick.id];
      current.classList.add("is-active");
    };
    window.addEventListener("scroll", mark, { passive: true });
    mark();
  } else if (toc) {
    toc.parentElement.hidden = true;
  }

  // Pictures: click for the full size.
  main.querySelectorAll(".gd-fig img").forEach(function (img) {
    img.addEventListener("click", function () {
      var layer = document.createElement("div");
      layer.className = "gd-zoom";
      layer.setAttribute("role", "dialog");
      layer.setAttribute("aria-label", img.alt);
      var big = document.createElement("img");
      big.src = img.currentSrc || img.src;
      big.alt = img.alt;
      layer.appendChild(big);
      var close = function () { layer.remove(); document.removeEventListener("keydown", onKey); };
      var onKey = function (e) { if (e.key === "Escape") close(); };
      layer.addEventListener("click", close);
      document.addEventListener("keydown", onKey);
      document.body.appendChild(layer);
    });
  });
})();
