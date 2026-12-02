import * as React from "react";
import { createRoot } from "react-dom/client";

/*
 * 真实渲染对照装置：把 React 暴露成宿主加载器会给插件的那几个模块。
 *
 * 宿主的客户端模块表里，插件能 require 到 "react" / "react/jsx-runtime" /
 * "@deepseek-ai/dsh-client-ui-primitives"。这里用同一份 React 顶上，
 * 于是 client/client.js 在浏览器里跑的就是它在宿主里跑的那条路径。
 */
window.__HARNESS_REACT__ = React;
window.__HARNESS_REACT_JSX__ = { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment };
window.__HARNESS_PRIMITIVES__ = {};
window.__HARNESS_ROOT__ = createRoot;
