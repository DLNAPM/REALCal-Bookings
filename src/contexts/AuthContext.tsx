import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '../lib/firebase';
import { doc, getDoc, setDoc, serverTimestamp, onSnapshot } from 'firebase/firestore';

export const DEFAULT_INACTIVITY_TIMEOUT_MINUTES = 15;
export const MIN_INACTIVITY_TIMEOUT_MINUTES = 1;
export const MAX_INACTIVITY_TIMEOUT_MINUTES = 240;

export const normalizeInactivityMinutes = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed) || parsed < MIN_INACTIVITY_TIMEOUT_MINUTES || parsed > MAX_INACTIVITY_TIMEOUT_MINUTES) {
    return null;
  }
  return parsed;
};

const getLocalTimeoutStorageKey = (uid: string) => `realcal_inactivity_timeout_${uid}`;

const readCachedTimeout = (uid: string): number | null => {
  try {
    return normalizeInactivityMinutes(localStorage.getItem(getLocalTimeoutStorageKey(uid)));
  } catch {
    return null;
  }
};

const writeCachedTimeout = (uid: string, minutes: number) => {
  try {
    localStorage.setItem(getLocalTimeoutStorageKey(uid), String(minutes));
  } catch {}
};

export interface AuthUser {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: 'user' | 'admin';
  tollFreeAccept?: boolean;
  inactivityTimeoutMinutes: number;
}

export const ADMIN_EMAILS = [
  'dlaniger.napm.consulting@gmail.com',
  'monnib30228@gmail.com',
  'reach_dlaniger@hotmail.com',
  'billing@cashgroupproperties.com',
  'support@cshproperties.com',
  'cynthia@cshproperties.com',
  'markus@cshproperties.com'
];

export const isAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase().trim());
};

interface AuthContextType {
  user: AuthUser | null;
  loading: boolean;
  isUserSettingsOpen: boolean;
  openUserSettings: () => void;
  closeUserSettings: () => void;
  updateInactivityTimeout: (minutes: number) => Promise<number>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isUserSettingsOpen: false,
  openUserSettings: () => {},
  closeUserSettings: () => {},
  updateInactivityTimeout: async (m) => m,
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [isUserSettingsOpen, setIsUserSettingsOpen] = useState(false);

  const openUserSettings = useCallback(() => setIsUserSettingsOpen(true), []);
  const closeUserSettings = useCallback(() => setIsUserSettingsOpen(false), []);

  const updateInactivityTimeout = useCallback(
    async (minutesInput: number): Promise<number> => {
      const normalized = normalizeInactivityMinutes(minutesInput);
      if (normalized === null) {
        throw new Error(
          `Inactivity timeout must be between ${MIN_INACTIVITY_TIMEOUT_MINUTES} and ${MAX_INACTIVITY_TIMEOUT_MINUTES} minutes.`
        );
      }
      if (!user?.uid) {
        throw new Error('You must be signed in to update user settings.');
      }

      // Immediately update local state & browser cache so the active timer updates right away
      writeCachedTimeout(user.uid, normalized);
      setUser((prev) => (prev ? { ...prev, inactivityTimeoutMinutes: normalized } : prev));

      // Persist to server settings store (which also syncs Firestore via Admin SDK)
      const res = await fetch(`/api/user-settings/${encodeURIComponent(user.uid)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-uid': user.uid,
          'x-user-email': user.email || '',
          'x-user-role': user.role || 'user',
        },
        body: JSON.stringify({ inactivityTimeoutMinutes: normalized }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Failed to save inactivity timeout setting.');
      }

      // Best-effort client Firestore sync (won't block if rules haven't been redeployed yet)
      if (db) {
        try {
          await setDoc(doc(db, 'users', user.uid), { inactivityTimeoutMinutes: normalized }, { merge: true });
        } catch (fsErr) {
          console.warn('[AuthContext] Client Firestore timeout sync skipped:', fsErr);
        }
      }

      return normalized;
    },
    [user?.uid, user?.email, user?.role]
  );

  useEffect(() => {
    if (!auth || !db) {
      setLoading(false);
      return;
    }

    let userUnsubscribe: (() => void) | null = null;

    const hydrateTimeoutFromServer = async (uid: string, email: string, role: 'user' | 'admin') => {
      try {
        const res = await fetch(`/api/user-settings/${encodeURIComponent(uid)}`, {
          headers: {
            'x-user-uid': uid,
            'x-user-email': email,
            'x-user-role': role,
          },
        });
        if (!res.ok) return;
        const data = await res.json();
        const serverVal = normalizeInactivityMinutes(data?.inactivityTimeoutMinutes);
        if (serverVal !== null && data?.isConfigured) {
          writeCachedTimeout(uid, serverVal);
          setUser((prev) =>
            prev && prev.uid === uid ? { ...prev, inactivityTimeoutMinutes: serverVal } : prev
          );
        }
      } catch {}
    };

    const authUnsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      console.log("Auth state changed:", firebaseUser ? `Logged in: ${firebaseUser.email}` : "Logged out");
      
      // Clear existing snapshot listener
      if (userUnsubscribe) {
        console.log("Clearing previous user snapshot listener");
        userUnsubscribe();
        userUnsubscribe = null;
      }

      if (firebaseUser) {
        const userRef = doc(db!, 'users', firebaseUser.uid);
        const cachedTimeout = readCachedTimeout(firebaseUser.uid);
        
        try {
          // Ensure user document exists
          console.log(`Checking Firestore for user: ${firebaseUser.uid} (${firebaseUser.email})`);
          const userSnap = await getDoc(userRef);
          
          let role: 'user' | 'admin' = 'user';
          if (isAdminEmail(firebaseUser.email)) {
            role = 'admin';
            console.log("Detected admin email, assigning admin role in creation/sync");
          }

          if (!userSnap.exists()) {
            console.log("User record not found in Firestore. Creating new profile...");
            await setDoc(userRef, {
              email: firebaseUser.email || '',
              displayName: firebaseUser.displayName || 'Guest',
              photoURL: firebaseUser.photoURL || '',
              role,
              createdAt: serverTimestamp(),
            });
            console.log("User record created successfully.");
          } else {
            console.log("User record found. Setting up real-time listener.");
            if (isAdminEmail(firebaseUser.email) && userSnap.data()?.role !== 'admin') {
              console.log("Upgrading user record to admin role in Firestore...");
              await setDoc(userRef, { role: 'admin' }, { merge: true });
            }
          }

          // Hydrate server-persisted inactivity timeout setting
          void hydrateTimeoutFromServer(firebaseUser.uid, firebaseUser.email || '', role);

          // Set up real-time listener for the user record
          userUnsubscribe = onSnapshot(userRef, (docSnap) => {
            if (docSnap.exists()) {
              const data = docSnap.data();
              console.log("User document data update:", data);
              
              let currentRole = data.role || 'user';
              if (isAdminEmail(firebaseUser.email)) {
                currentRole = 'admin';
              }

              const fsTimeout = normalizeInactivityMinutes(data.inactivityTimeoutMinutes);
              const latestCached = readCachedTimeout(firebaseUser.uid);
              const resolvedTimeout = fsTimeout ?? latestCached ?? DEFAULT_INACTIVITY_TIMEOUT_MINUTES;
              if (fsTimeout !== null) {
                writeCachedTimeout(firebaseUser.uid, fsTimeout);
              }

              setUser({
                uid: firebaseUser.uid,
                email: firebaseUser.email || '',
                displayName: firebaseUser.displayName || 'Guest',
                photoURL: firebaseUser.photoURL || '',
                role: currentRole as 'user' | 'admin',
                tollFreeAccept: data.tollFreeAccept,
                inactivityTimeoutMinutes: resolvedTimeout,
              });
              console.log("AuthContext state updated with user data.");
              setLoading(false);
            } else {
              console.warn("User document exists but is empty? Failsafe loading=false");
              setLoading(false);
            }
          }, (error) => {
            console.error("Firestore User Snapshot Error:", error);
            const fallbackRole: 'user' | 'admin' = isAdminEmail(firebaseUser.email) ? 'admin' : 'user';
            setUser({
              uid: firebaseUser.uid,
              email: firebaseUser.email || '',
              displayName: firebaseUser.displayName || 'Guest',
              photoURL: firebaseUser.photoURL || '',
              role: fallbackRole,
              inactivityTimeoutMinutes: cachedTimeout ?? DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
            });
            void hydrateTimeoutFromServer(firebaseUser.uid, firebaseUser.email || '', fallbackRole);
            setLoading(false);
          });
        } catch (err) {
          console.error("Critical Auth Persistence Error:", err);
          const fallbackRole: 'user' | 'admin' = isAdminEmail(firebaseUser.email) ? 'admin' : 'user';
          setUser({
            uid: firebaseUser.uid,
            email: firebaseUser.email || '',
            displayName: firebaseUser.displayName || 'Guest',
            photoURL: firebaseUser.photoURL || '',
            role: fallbackRole,
            inactivityTimeoutMinutes: cachedTimeout ?? DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
          });
          void hydrateTimeoutFromServer(firebaseUser.uid, firebaseUser.email || '', fallbackRole);
          setLoading(false);
        }
      } else {
        setUser(null);
        setIsUserSettingsOpen(false);
        setLoading(false);
      }
    });

    return () => {
      authUnsubscribe();
      if (userUnsubscribe) userUnsubscribe();
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isUserSettingsOpen,
        openUserSettings,
        closeUserSettings,
        updateInactivityTimeout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
