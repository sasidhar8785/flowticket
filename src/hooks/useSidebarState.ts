
import { useState, useEffect } from "react";

export function useSidebarState() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  // Get sidebar state from localStorage on component mount
  useEffect(() => {
    const savedState = localStorage.getItem("sidebar:collapsed");
    if (savedState !== null) {
      setCollapsed(savedState === "true");
    }
  }, []);

  // Toggle sidebar collapsed state
  const toggleSidebar = () => {
    const newState = !collapsed;
    setCollapsed(newState);
    // Save state to localStorage
    localStorage.setItem("sidebar:collapsed", String(newState));
  };

  // Toggle mobile sidebar
  const toggleMobileSidebar = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMobileOpen(!mobileOpen);
  };
  
  return {
    collapsed,
    setCollapsed,
    mobileOpen,
    setMobileOpen,
    toggleSidebar,
    toggleMobileSidebar
  };
}
