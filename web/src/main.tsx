import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import "./styles.css";
import Login from "./core/Login";
import ClientShell from "./core/ClientShell";
import PublicPage from "./core/PublicPage";
import AdminApp from "./admin/AdminApp";

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Routes>
      <Route path="/" element={<Login />} />
      <Route path="*" element={<Navigate to="/" replace />} />
      <Route path="/c/:slug/*" element={<ClientShell />} />
      <Route path="/p/:slug/*" element={<PublicPage />} />
      <Route path="/admin/*" element={<AdminApp />} />
    </Routes>
  </BrowserRouter>
);
