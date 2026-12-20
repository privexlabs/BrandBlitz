import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DigestSettings } from "./DigestSettings";

const { apiGetMock, apiPutMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPutMock: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  createApiClient: () => ({
    get: apiGetMock,
    put: apiPutMock,
  }),
}));

describe("DigestSettings", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPutMock.mockReset();
  });

  it("loads current preferences from the API on mount", async () => {
    apiGetMock.mockResolvedValueOnce({
      data: {
        preferences: {
          brandId: "brand-1",
          enabled: true,
          frequency: "daily",
        },
      },
    });

    render(<DigestSettings brandId="brand-1" apiToken="tok-123" />);

    expect(screen.getByText("Loading digest preferences...")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByLabelText("Enable email digest")).toBeChecked();
    });

    expect(apiGetMock).toHaveBeenCalledWith("/brands/brand-1/digest-preferences", {
      skipErrorToast: true,
    });
    expect(screen.getByLabelText("Frequency")).toHaveValue("daily");
  });

  it("persists updated preferences via PUT and shows confirmation", async () => {
    apiGetMock.mockResolvedValueOnce({
      data: {
        preferences: {
          brandId: "brand-1",
          enabled: false,
          frequency: "weekly",
        },
      },
    });
    apiPutMock.mockResolvedValueOnce({
      data: {
        preferences: {
          brandId: "brand-1",
          enabled: true,
          frequency: "monthly",
        },
      },
    });

    render(<DigestSettings brandId="brand-1" apiToken="tok-123" />);

    const checkbox = await screen.findByLabelText("Enable email digest");
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);
    const select = screen.getByLabelText("Frequency");
    fireEvent.change(select, { target: { value: "monthly" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Preferences" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("Preferences saved successfully");
    });

    expect(apiPutMock).toHaveBeenCalledWith(
      "/brands/brand-1/digest-preferences",
      { enabled: true, frequency: "monthly" },
      { skipErrorToast: true }
    );
  });

  it("renders an alert when loading preferences fails", async () => {
    apiGetMock.mockRejectedValueOnce({
      response: { data: { error: "Forbidden" } },
    });

    render(<DigestSettings brandId="brand-1" apiToken="tok-123" />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Forbidden");
    });
  });

  it("renders an alert and does not show a fake saved state when saving fails", async () => {
    apiGetMock.mockResolvedValueOnce({
      data: {
        preferences: {
          brandId: "brand-1",
          enabled: true,
          frequency: "weekly",
        },
      },
    });
    apiPutMock.mockRejectedValueOnce({
      response: { data: { message: "Unable to save digest settings" } },
    });

    render(<DigestSettings brandId="brand-1" apiToken="tok-123" />);

    const saveButton = await screen.findByRole("button", { name: "Save Preferences" });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Unable to save digest settings");
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
