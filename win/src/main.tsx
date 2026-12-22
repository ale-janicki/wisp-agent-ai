import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isPillWindow } from "./shell/bridge";
import "./styles/global.css";

// The separate pill window loads only its own small page; the app (sidecar, tabs, terminal…) is never imported there.
const page = isPillWindow() ? import("./PillWindow").then((m) => <m.PillWindow />) : import("./App").then((m) => <m.App />);
const root = createRoot(document.getElementById("root")!);
void page.then((element) => root.render(<StrictMode>{element}</StrictMode>));
