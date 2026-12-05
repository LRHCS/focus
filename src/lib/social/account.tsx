/**
 * Who is signed in (optional account). One copy for the whole main window
 * (sync, Settings → Account, Settings → Notion).
 */
import { createContext, useContext, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { useSession } from "./api";

type Account = {
  /** undefined = still loading, null = signed out. */
  session: Session | null | undefined;
};

const AccountContext = createContext<Account>({ session: undefined });

export const useAccount = () => useContext(AccountContext);

export function AccountProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  return <AccountContext.Provider value={{ session }}>{children}</AccountContext.Provider>;
}
