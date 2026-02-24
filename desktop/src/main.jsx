import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import "@chatscope/chat-ui-kit-styles/dist/default/styles.min.css";

createRoot(document.getElementById("root")).render(<App />);
