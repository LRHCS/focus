/**
 * Focus Social: who is signed in, and their profile. One copy for the whole
 * main window (login gate, Friends, Settings → Account).
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { social, useSession } from "./api";
import { PROFILE_CREATED, type Profile } from "./model";

type Account = {
  /** undefined = still loading, null = signed out. */
  session: Session | null | undefined;
  /** undefined = loading, null = signed in but no username yet. */
  profile: Profile | null | undefined;
  setProfile: (p: Profile) => void;
};

const AccountContext = createContext<Account>({ session: undefined, profile: undefined, setProfile: () => {} });

export const useAccount = () => useContext(AccountContext);

export function AccountProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const [profile, setProfileState] = useState<Profile | null | undefined>(undefined);
  const me = session?.user.id;

  useEffect(() => {
    if (!me) {
      setProfileState(session === null ? null : undefined);
      return;
    }
    setProfileState(undefined);
    social.myProfile(me).then(setProfileState, () => setProfileState(null));
  }, [me, session === null]);

  const setProfile = (p: Profile) => {
    setProfileState(p);
    window.dispatchEvent(new Event(PROFILE_CREATED)); // sync can start publishing
  };
  return <AccountContext.Provider value={{ session, profile, setProfile }}>{children}</AccountContext.Provider>;
}
