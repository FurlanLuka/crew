import { createRoot } from 'react-dom/client';
import { OsTab } from './os/OsTab.js';
import { logPageFacts } from './page-facts.js';
import { useScreen } from './router.js';
import { useWindowControls } from './use-window-controls.js';

const App = () => {
	useWindowControls();

	return <OsTab screen={useScreen()} />;
};

const root = document.getElementById('root');

if (root) {
	void logPageFacts();
	createRoot(root).render(<App />);
}
