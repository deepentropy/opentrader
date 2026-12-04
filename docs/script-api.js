// Script API reference: the search box keeps the entries whose name has every typed word (e.g. "ta sma",
// "entry"); a section without one is hidden, and so are its links in the contents.
(function () {
  var input = document.querySelector(".api-search");
  if (!input) return;
  var items = Array.prototype.slice.call(document.querySelectorAll(".api-main [data-name]"));
  var sections = Array.prototype.slice.call(document.querySelectorAll(".api-main > .api-section"));
  var links = Array.prototype.slice.call(document.querySelectorAll(".api-toc a"));
  var empty = document.querySelector(".api-empty");
  var timer = 0;

  function apply() {
    var words = input.value.toLowerCase().split(/[\s.()]+/).filter(Boolean);
    // a word matches the start of a part of the name ("sma": ta.sma, not session.ismarket); when nothing starts
    // with it, anywhere in the name ("over": ta.crossover)
    var starts = function (name, w) { return name.split(/[._]/).some(function (part) { return part.indexOf(w) === 0; }); };
    var anywhere = function (name, w) { return name.indexOf(w) >= 0; };
    var test = items.some(function (el) {
      var name = el.getAttribute("data-name");
      return words.length && words.every(function (w) { return starts(name, w); });
    }) ? starts : anywhere;
    items.forEach(function (el) {
      var name = el.getAttribute("data-name");
      el.hidden = !words.every(function (w) { return test(name, w); });
    });
    var shown = 0;
    sections.forEach(function (section) {
      var visible = !words.length || section.querySelector("[data-name]:not([hidden])") !== null;
      section.hidden = !visible;
      if (visible) shown++;
      links.forEach(function (a) {
        if (a.getAttribute("href") === "#" + section.id) a.hidden = !visible;
      });
    });
    // nested sections (chart.point) follow their entries
    Array.prototype.forEach.call(document.querySelectorAll(".api-section .api-section"), function (s) {
      s.hidden = words.length > 0 && s.querySelector("[data-name]:not([hidden])") === null;
    });
    empty.hidden = shown > 0;
  }

  input.addEventListener("input", function () {
    clearTimeout(timer);
    timer = setTimeout(apply, 120);
  });
  // "/" focuses the search, as on code reference sites
  document.addEventListener("keydown", function (e) {
    if (e.key === "/" && document.activeElement !== input && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      input.focus();
    }
  });
})();
