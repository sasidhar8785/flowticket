import { useLocation, useNavigate } from "react-router";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Home, ArrowLeft } from "lucide-react";

const NotFound = () => {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    document.title = "Page not found | FlowTicket";
  }, [location.pathname]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="mx-auto max-w-md text-center">
        <p className="text-6xl font-semibold text-muted-foreground/40" aria-hidden="true">404</p>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-3 text-muted-foreground">
          We couldn't find <code className="rounded bg-muted px-1.5 py-0.5 text-sm">{location.pathname}</code>. It may
          have moved, or the link may be wrong.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Button variant="outline" className="h-11" onClick={() => navigate(-1)}>
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            Go back
          </Button>
          <Button className="h-11" onClick={() => navigate("/dashboard")}>
            <Home className="mr-2 h-4 w-4" aria-hidden="true" />
            Go to dashboard
          </Button>
        </div>
      </div>
    </main>
  );
};

export default NotFound;
