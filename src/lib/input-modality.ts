const navigationKeys = new Set(["Tab", "Enter", " ", "Escape", "Home", "End", "PageUp", "PageDown"]);

export function initInputModality() {
  const root = document.documentElement;
  root.dataset.inputModality = "keyboard";
  const pointer = () => { root.dataset.inputModality = "pointer"; };
  const keyboard = (event: KeyboardEvent) => {
    if (navigationKeys.has(event.key) || event.key.startsWith("Arrow") || event.ctrlKey || event.metaKey) {
      root.dataset.inputModality = "keyboard";
    }
  };
  document.addEventListener("pointerdown", pointer, true);
  document.addEventListener("keydown", keyboard, true);
  return () => {
    document.removeEventListener("pointerdown", pointer, true);
    document.removeEventListener("keydown", keyboard, true);
  };
}
