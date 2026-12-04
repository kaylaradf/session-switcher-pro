(function initSwitchingPage() {
  const params = new URLSearchParams(window.location.search);
  const name = params.get("name");
  const theme = params.get("theme");

  let resolved: "light" | "dark" = "dark";
  if (theme === "light") {
    resolved = "light";
  } else if (theme === "dark") {
    resolved = "dark";
  } else {
    const prefersLight =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
    resolved = prefersLight ? "light" : "dark";
  }
  document.documentElement.setAttribute("data-theme", resolved);

  const titleEl = document.getElementById("titleText");
  if (titleEl && name) {
    titleEl.textContent = `Switching to ${name}…`;
  }
})();
