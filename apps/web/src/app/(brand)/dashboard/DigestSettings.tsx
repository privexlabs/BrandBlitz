"use client";

import { useEffect, useRef, useState } from "react";
import { createApiClient } from "@/lib/api";

export type DigestFrequency = "daily" | "weekly" | "monthly";

export interface DigestPreferences {
  enabled: boolean;
  frequency: DigestFrequency;
}

interface DigestSettingsProps {
  brandId: string;
  apiToken?: string;
}

const DEFAULT_PREFERENCES: DigestPreferences = {
  enabled: false,
  frequency: "weekly",
};

function getErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object") {
    const responseData = (error as { response?: { data?: unknown } }).response?.data;
    if (responseData && typeof responseData === "object") {
      const body = responseData as Record<string, unknown>;
      if (typeof body.message === "string" && body.message.trim()) {
        return body.message;
      }
      if (typeof body.error === "string" && body.error.trim()) {
        return body.error;
      }
      if (body.error && typeof body.error === "object") {
        const nestedMessage = (body.error as Record<string, unknown>).message;
        if (typeof nestedMessage === "string" && nestedMessage.trim()) {
          return nestedMessage;
        }
      }
    }
    if (error instanceof Error && error.message.trim()) {
      return error.message;
    }
  }
  return fallback;
}

export function DigestSettings({ brandId, apiToken }: DigestSettingsProps) {
  const [preferences, setPreferences] = useState<DigestPreferences>(DEFAULT_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const api = createApiClient(apiToken);
    api
      .get<{ preferences?: Partial<DigestPreferences> }>(`/brands/${brandId}/digest-preferences`, {
        skipErrorToast: true,
      })
      .then((res) => {
        if (cancelled) return;
        const incoming = res.data?.preferences;
        if (
          incoming &&
          typeof incoming.enabled === "boolean" &&
          (incoming.frequency === "daily" ||
            incoming.frequency === "weekly" ||
            incoming.frequency === "monthly")
        ) {
          setPreferences({
            enabled: incoming.enabled,
            frequency: incoming.frequency,
          });
        } else {
          setPreferences(DEFAULT_PREFERENCES);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(getErrorMessage(err, "Failed to load email digest preferences."));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [brandId, apiToken]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);

    try {
      const api = createApiClient(apiToken);
      const res = await api.put<{ preferences?: Partial<DigestPreferences> }>(
        `/brands/${brandId}/digest-preferences`,
        preferences,
        { skipErrorToast: true }
      );
      const updated = res.data?.preferences;
      if (
        updated &&
        typeof updated.enabled === "boolean" &&
        (updated.frequency === "daily" ||
          updated.frequency === "weekly" ||
          updated.frequency === "monthly")
      ) {
        setPreferences({
          enabled: updated.enabled,
          frequency: updated.frequency,
        });
      }
      setSaved(true);
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = setTimeout(() => setSaved(false), 3000);
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Failed to save email digest preferences."));
    } finally {
      setSaving(false);
    }
  };

  const enabledInputId = `digest-enabled-${brandId}`;
  const frequencySelectId = `digest-frequency-${brandId}`;

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <h3 className="mb-4 text-lg font-semibold text-gray-900">Email Performance Digest</h3>
      <p className="mb-6 text-sm text-gray-600">
        Receive a periodic summary of your challenge performance, completion rates, and spend.
      </p>

      {loading ? (
        <p className="text-sm text-gray-500">Loading digest preferences...</p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center">
            <input
              type="checkbox"
              id={enabledInputId}
              checked={preferences.enabled}
              disabled={saving}
              onChange={(e) => {
                setSaved(false);
                setPreferences({ ...preferences, enabled: e.target.checked });
              }}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <label htmlFor={enabledInputId} className="ml-2 text-sm font-medium text-gray-700">
              Enable email digest
            </label>
          </div>

          {preferences.enabled && (
            <div>
              <label
                htmlFor={frequencySelectId}
                className="mb-2 block text-sm font-medium text-gray-700"
              >
                Frequency
              </label>
              <select
                id={frequencySelectId}
                value={preferences.frequency}
                disabled={saving}
                onChange={(e) => {
                  setSaved(false);
                  setPreferences({
                    ...preferences,
                    frequency: e.target.value as DigestFrequency,
                  });
                }}
                className="block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center rounded-md border border-transparent bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Preferences"}
          </button>

          {saved && (
            <p role="status" className="text-sm font-medium text-green-600">
              Preferences saved successfully
            </p>
          )}

          {error && (
            <p role="alert" className="text-sm font-medium text-red-600">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
