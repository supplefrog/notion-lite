import { createRoot } from "react-dom/client";
import App from "./App";
import { initInputModality } from "./lib/input-modality";
import { initTheme } from "./lib/theme";
import "./styles/tokens.css";
import "./styles/app.css";

initTheme();
initInputModality();
createRoot(document.getElementById("root")!).render(<App />);

if (import.meta.env.PROD && import.meta.env.VITE_DEMO_ONLY !== "true" && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
    console.warn("The offline app shell could not be installed.", error);
  });
}
