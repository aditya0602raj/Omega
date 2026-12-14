import { Component, type ErrorInfo, type ReactElement, type ReactNode } from "react";
import { studioTelemetry, type StudioUiTelemetryClient } from "./client.js";

export interface StudioErrorBoundaryProps {
  readonly children: ReactNode;
  readonly telemetry?: StudioUiTelemetryClient;
}

interface StudioErrorBoundaryState {
  readonly hasError: boolean;
}

/**
 * Top-level React ErrorBoundary for Omega Studio UI.
 * Captures scrubbed crash stack traces as `$exception` events (never props, prompts, or user state)
 * and renders a clean recovery screen.
 */
export class StudioErrorBoundary extends Component<StudioErrorBoundaryProps, StudioErrorBoundaryState> {
  override state: StudioErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): StudioErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    const client = Object.hasOwn(this.props, "telemetry") && this.props.telemetry !== undefined
      ? this.props.telemetry
      : studioTelemetry;
    client.captureException(error, "error-boundary", false);
    void client.flush();
  }

  override render(): ReactElement | ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="home-page" role="alert" data-testid="studio-error-boundary">
        <div className="home-column">
          <h1 className="home-title">Something went wrong in Omega Studio</h1>
          <p className="muted">
            An unexpected UI error occurred. No prompts, traces, or local files were included in crash telemetry.
          </p>
          <p>
            <button
              type="button"
              className="button"
              data-testid="studio-error-reload"
              onClick={() => {
                if (typeof window !== "undefined") window.location.reload();
              }}
            >
              Reload Studio
            </button>
          </p>
        </div>
      </main>
    );
  }
}
