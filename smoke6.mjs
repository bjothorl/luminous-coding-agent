import React from "react";
import { render } from "ink";
import { StatusBar } from "./dist/tui/StatusBar.js";
const status = { input: 2022177, output: 26343, context: 0, baseURL: "http://localhost:8080/v1", dontCare: true, model: "qwen3-32b" };
render(React.createElement(StatusBar, { status })).waitUntilExit();
