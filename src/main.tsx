import ReactDOM from 'react-dom/client';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import App from './App';
import './index.css';

const theme = createTheme({
  palette: {
    primary: { main: '#0f766e' },
    error: { main: '#d92d20' },
    warning: { main: '#d97706' },
    success: { main: '#12805c' },
    background: { default: '#f2f5f7', paper: '#ffffff' },
  },
  typography: {
    fontFamily:
      '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", system-ui, -apple-system, sans-serif',
    fontSize: 13,
  },
  shape: { borderRadius: 10 },
  components: {
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          fontSize: 12,
          backgroundColor: '#17212b',
          padding: '6px 9px',
          borderRadius: 6,
        },
      },
    },
    MuiSwitch: {
      styleOverrides: {
        root: { padding: 6 },
      },
    },
  },
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <ThemeProvider theme={theme}>
    <App />
  </ThemeProvider>,
);
