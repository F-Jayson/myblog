import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./styles.css";

const container = document.getElementById("root");
if (!container) {
	// index.html 的挂载节点缺失时，createRoot(null) 只会抛出难以定位的 TypeError
	throw new Error('挂载节点 #root 未找到，请检查 index.html 中的 <div id="root">');
}

createRoot(container).render(
	<StrictMode>
		<BrowserRouter>
			<App />
		</BrowserRouter>
	</StrictMode>,
);
