import { QueryClient } from "@tanstack/react-query";

/** Files change rarely, so 5 minutes keeps browsing cheap. Queries for live data set their own `refetchInterval`. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      retry: 1,
    },
  },
});
