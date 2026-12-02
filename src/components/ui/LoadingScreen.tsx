
import { Loader2 } from "lucide-react";

const LoadingScreen = () => {
  return (
    <div className="h-screen w-full flex flex-col items-center justify-center bg-background">
      <Loader2 className="h-12 w-12 text-primary animate-spin" />
      <p className="mt-4 text-lg text-muted-foreground">Loading...</p>
    </div>
  );
};

export default LoadingScreen;
