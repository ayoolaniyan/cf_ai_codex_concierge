import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

function App() {
	return <h1>Codex Concierge</h1>;
}

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
