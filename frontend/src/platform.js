import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

// True inside the Android / iOS app (Capacitor), false in the browser.
export const isNativeApp = Capacitor.isNativePlatform();

// The website uses relative /api URLs (Vercel proxies them). The app has no
// server of its own, so it calls the API at an absolute URL set at build time.
export const API_BASE = isNativeApp ? import.meta.env.VITE_API_BASE || '' : '';

// Public website address, used for links shown to people (e.g. shared credentials).
export const PUBLIC_SITE_URL = isNativeApp
  ? import.meta.env.VITE_PUBLIC_SITE_URL || 'https://x-crypto-five.vercel.app'
  : window.location.origin;

// The app keeps its long-lived refresh token in the phone's secure storage
// (Android Keystore / iOS Keychain). The website never sees it: it lives in an
// HttpOnly cookie there.
const REFRESH_KEY = 'stakora.refresh';

export async function loadRefreshToken() {
  if (!isNativeApp) return null;
  try {
    return await SecureStorage.getItem(REFRESH_KEY);
  } catch {
    return null;
  }
}

export async function saveRefreshToken(token) {
  if (!isNativeApp || !token) return;
  await SecureStorage.setItem(REFRESH_KEY, token);
}

export async function clearRefreshToken() {
  if (!isNativeApp) return;
  try {
    await SecureStorage.removeItem(REFRESH_KEY);
  } catch {
    /* already gone */
  }
}
