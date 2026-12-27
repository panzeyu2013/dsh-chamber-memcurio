/**
 * Independently evaluated client bundles can share a document. Keep the
 * lease count on the actual style element so each bundle releases only its
 * own hold. Use distinct IDs from older bundles with module-local counters.
 */
export function holdStyle(id: string, css: string): () => void {
  if (typeof document === "undefined") return () => undefined;
  let tag = document.getElementById(id);
  if (!tag) {
    tag = document.createElement("style");
    tag.id = id;
    tag.setAttribute("data-plugin-css", "memcurio");
    tag.textContent = css;
    document.head.appendChild(tag);
  }
  const count = () => Number(tag.dataset.memcurioHolders ?? 0);
  tag.dataset.memcurioHolders = String(count() + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = count() - 1;
    if (remaining > 0) tag.dataset.memcurioHolders = String(remaining);
    else tag.remove();
  };
}
