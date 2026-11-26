import { Routes, Route } from "react-router-dom";
import NavBar from "./components/NavBar.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import Landing from "./pages/Landing.jsx";
import Research from "./pages/Research.jsx";
import Login from "./pages/Login.jsx";
import Signup from "./pages/Signup.jsx";
import History from "./pages/History.jsx";

export default function App() {
  return (
    <div className="min-h-screen bg-tristesse text-tart antialiased selection:bg-brandywine selection:text-white">
      <NavBar />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/research" element={<Research />} />
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route
          path="/history"
          element={
            <ProtectedRoute>
              <History />
            </ProtectedRoute>
          }
        />
      </Routes>
    </div>
  );
}
