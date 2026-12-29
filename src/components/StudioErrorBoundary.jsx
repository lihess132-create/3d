import React from 'react';
import { AlertTriangle } from 'lucide-react';


// ============================================================================

class StudioErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, msg: '' };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, msg: error?.message || 'Unexpected rendering error' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-screen bg-[#0d0f14] text-slate-200 flex flex-col items-center justify-center p-6 text-center gap-3">
          <AlertTriangle className="w-10 h-10 text-rose-400" />
          <h1 className="text-lg font-bold">AetherForm 3D — Recovery</h1>
          <p className="text-xs text-slate-400 max-w-md">{this.state.msg}</p>
          <button onClick={() => window.location.reload()} className="px-4 py-2 rounded-lg bg-[#4f8cff] text-white text-xs font-bold">
            Reload Studio
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
export default StudioErrorBoundary;
