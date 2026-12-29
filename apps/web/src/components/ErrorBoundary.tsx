/**
 * The reusable render error boundary. Some District Locks helpers throw rather
 * than invent a value, and they run during render. Without this, one throw
 * blanks the whole route. Retry remounts the children.
 */
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { ErrorState } from "./StateViews.js";

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** The `ErrorState` noun, e.g. `"the District Locks tab"`. */
  resource: string;
  /** Called after the reset, for a caller that also wants to refetch. */
  onRetry?: () => void;
  /** Receives the caught error. The boundary logs nothing: React already reports it. */
  onError?: (error: unknown, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  resetKey: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, resetKey: 0 };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  private handleRetry = (): void => {
    this.setState((previous) => ({ hasError: false, resetKey: previous.resetKey + 1 }));
    this.props.onRetry?.();
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return <ErrorState resource={this.props.resource} onRetry={this.handleRetry} />;
    }
    // A keyed fragment: a retry remounts from scratch, with no extra DOM node.
    return <Fragment key={this.state.resetKey}>{this.props.children}</Fragment>;
  }
}
