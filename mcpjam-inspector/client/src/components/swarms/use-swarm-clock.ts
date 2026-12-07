import { useEffect, useState } from "react";

/** Update the wall clock once a second while the view needs it. */
export function useSwarmClock(until: number): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (Date.now() >= until) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);

  return now;
}
