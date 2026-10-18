import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error caught by ErrorBoundary:', error, errorInfo);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 my-4 bg-rose-50/70 border border-rose-200 rounded-xl text-rose-800 flex flex-col items-center justify-center text-center space-y-3">
          <div className="p-3 bg-rose-100 text-rose-600 rounded-full">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div>
            <h4 className="font-semibold text-sm text-rose-900">
              {this.props.fallbackTitle || '组件加载或渲染遇到异常'}
            </h4>
            <p className="text-xs text-rose-600 font-mono mt-1 max-w-lg break-words">
              {this.state.error?.message || '未知渲染错误'}
            </p>
          </div>
          <button
            onClick={this.handleReset}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer shadow-sm"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>重试恢复</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
