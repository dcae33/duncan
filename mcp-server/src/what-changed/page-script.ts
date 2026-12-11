/**
 * The page's own script. The page works without it and without storage: it only adds stepping
 * between stops, the memory of the ones seen and the unfolding of a file in full.
 */
export function pageScript(storageKey: string): string {
  // Escaping the angle bracket keeps a key from ever closing the script element.
  const key = JSON.stringify(storageKey).replace(/</g, "\\u003c");
  return `
const storageKey = ${key};
const dots = [...document.querySelectorAll("nav a")];
const stops = [...document.querySelectorAll(".stop")];
const announcement = document.querySelector("nav p");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let seen = new Set();
let current = -1;
let waiting = false;
let moving = false;
let moveTimer = 0;
try { seen = new Set(JSON.parse(localStorage.getItem(storageKey) || "[]")); } catch { seen = new Set(); }

function remember() {
  try { localStorage.setItem(storageKey, JSON.stringify([...seen])); } catch { /* storage is optional */ }
}

function draw() {
  dots.forEach((dot, index) => {
    dot.classList.toggle("on", index === current);
    dot.classList.toggle("seen", seen.has(index));
    if (index === current) dot.setAttribute("aria-current", "step"); else dot.removeAttribute("aria-current");
  });
  announcement.textContent = current < 0 ? "Use J and K to step through" : "Stop " + (current + 1) + " of " + stops.length + ": " + stops[current].querySelector("h2").textContent.replace(/^\\d+/, "");
}

function locate() {
  waiting = false;
  if (moving) return;
  let reached = -1;
  stops.forEach((stop, index) => { if (stop.getBoundingClientRect().top < innerHeight * 0.45) reached = index; });
  if (reached === current) return;
  current = reached;
  if (current >= 0) { seen.add(current); remember(); }
  draw();
}

// While a move scrolls, the stop asked for stands as the current one, so quick presses add up instead of racing the scroll.
function go(index) {
  current = Math.max(0, Math.min(stops.length - 1, index));
  const stop = stops[current];
  seen.add(current);
  remember();
  draw();
  moving = true;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => { moving = false; locate(); }, reducedMotion.matches ? 100 : 800);
  stop.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth" });
  stop.classList.remove("found");
  void stop.offsetWidth;
  stop.classList.add("found");
}

function unfold(hash) {
  const target = hash ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
  if (target && target.tagName === "DETAILS") target.open = true;
}

dots.forEach((dot, index) => dot.addEventListener("click", (event) => { event.preventDefault(); go(index); }));
addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (event.key === "j") go(current + 1);
  if (event.key === "k") go(current - 1);
});
document.querySelectorAll('a[href^="#f"]').forEach((link) => link.addEventListener("click", () => unfold(link.getAttribute("href"))));
addEventListener("hashchange", () => unfold(location.hash));
addEventListener("scroll", () => { if (!waiting) { waiting = true; requestAnimationFrame(locate); } }, { passive: true });
unfold(location.hash);
draw();
locate();
`;
}
