import React, { Component, useEffect, useState, useCallback, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import DailyLogModule from './DailyLogModule.jsx';
import WorkoutModule from './WorkoutModule.jsx';
import HealthReportModule from './HealthReportModule.jsx';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-main">
          <div className="card">
            <h2 className="card-title">เกิดข้อผิดพลาดในแอป</h2>
            <p className="muted">{this.state.error?.message || 'Unknown error'}</p>
            <button
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              รีเฟรชหน้าเว็บ
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const DEFAULT_GOALS = {
  id: 1,
  target_weight_kg: 92.5,
  target_calories: 1800,
  target_protein_g: 120,
  alcohol_free_start_date: '2026-12-01'
};

function App() {
  const [activeTab, setActiveTab] = useState('daily');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [goals, setGoals] = useState(DEFAULT_GOALS);
  const [myFoods, setMyFoods] = useState([]);
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [dbError, setDbError] = useState('');
  const touchStartRef = useRef(null);

  const loadSharedData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) {
      setSyncStatus('offline');
      return;
    }

    try {
      const [{ data: goalsData, error: goalsErr }, { data: foodsData, error: foodsErr }] =
        await Promise.all([
          supabase.from('health_goals').select('*').order('id', { ascending: true }).limit(1),
          supabase.from('my_foods').select('*').order('food_name', { ascending: true })
        ]);

      if (goalsErr) throw goalsErr;
      if (foodsErr) throw foodsErr;

      if (goalsData && goalsData.length > 0) {
        setGoals(goalsData[0]);
      }
      setMyFoods(foodsData || []);
      setSyncStatus('connected');
      setDbError('');
    } catch (err) {
      setSyncStatus('offline');
      setDbError(err.message || 'ไม่สามารถเชื่อมต่อ Supabase ได้');
    }
  }, []);

  useEffect(() => {
    loadSharedData();

    if (!isSupabaseConfigured || !supabase) return undefined;

    const channel = supabase
      .channel('health-me-shared-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'my_foods' },
        () => loadSharedData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'health_goals' },
        () => loadSharedData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadSharedData]);

  const handleTouchStart = (e) => {
    const target = e.target;
    if (
      target.closest(
        '.chart-wrap, .mist-suggest-bar, .iphone-day-strip, input, textarea, select'
      )
    ) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e) => {
    if (!touchStartRef.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    touchStartRef.current = null;

    if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.4) return;

    // Swipe right -> open drawer; Swipe left -> close drawer
    if (dx > 0 && !drawerOpen) {
      setDrawerOpen(true);
    } else if (dx < 0 && drawerOpen) {
      setDrawerOpen(false);
    }
  };

  const selectTab = (tab) => {
    setActiveTab(tab);
    setDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div
      className="app-shell"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Slide-out Left Drawer (MIST style) */}
      <div
        className={`drawer-backdrop ${drawerOpen ? 'open' : ''}`}
        onClick={() => setDrawerOpen(false)}
      />
      <aside className={`drawer-panel ${drawerOpen ? 'open' : ''}`} aria-label="เมนูนำทาง">
        <div>
          <div style={{ padding: '0 14px 14px', fontWeight: 700, fontSize: 19 }}>
            Health Me
          </div>
          <nav className="drawer-nav">
            <button
              type="button"
              className={`drawer-item ${activeTab === 'daily' ? 'active' : ''}`}
              onClick={() => selectTab('daily')}
            >
              <span>📝</span>
              <span>บันทึกอาหาร</span>
            </button>
            <div className="drawer-divider" />
            <button
              type="button"
              className={`drawer-item ${activeTab === 'workout' ? 'active' : ''}`}
              onClick={() => selectTab('workout')}
            >
              <span>🏃</span>
              <span>ออกกำลังกาย</span>
            </button>
            <button
              type="button"
              className={`drawer-item ${activeTab === 'report' ? 'active' : ''}`}
              onClick={() => selectTab('report')}
            >
              <span>📊</span>
              <span>สรุปผล & คำนวณแคล</span>
            </button>
          </nav>
        </div>

        <div className="drawer-footer">
          <span className={`sync-badge ${syncStatus === 'connected' ? '' : 'offline'}`}>
            {syncStatus === 'connected' ? '● Synced' : '○ Setup'}
          </span>
          <div className="muted" style={{ fontSize: 12 }}>
            เป้า {goals.target_weight_kg} kg • {goals.target_calories} kcal •{' '}
            {goals.target_protein_g}g โปรตีน
          </div>
        </div>
      </aside>

      <main className="app-main">
        {!isSupabaseConfigured && (
          <div className="alert alert-warn">
            <strong>ยังไม่ได้ตั้งค่า Environment Variables:</strong> ใส่{' '}
            <code>VITE_SUPABASE_URL</code> และ <code>VITE_SUPABASE_ANON_KEY</code>
          </div>
        )}

        {dbError && (
          <div className="alert alert-error">
            <strong>Supabase แจ้งเตือน:</strong> {dbError}
          </div>
        )}

        {activeTab !== 'daily' && (
          <div className="subpage-topbar">
            <button
              type="button"
              className="mist-circle-btn"
              onClick={() => setDrawerOpen(true)}
              aria-label="เปิดเมนู"
            >
              =
            </button>
            <h1 className="subpage-title">
              {activeTab === 'workout' ? 'ออกกำลังกาย' : 'สรุปผล & คลังเมนู'}
            </h1>
          </div>
        )}

        {activeTab === 'daily' && (
          <DailyLogModule
            goals={goals}
            myFoods={myFoods}
            onRefreshShared={loadSharedData}
            onOpenMenu={() => setDrawerOpen(true)}
          />
        )}

        {activeTab === 'workout' && <WorkoutModule goals={goals} />}

        {activeTab === 'report' && (
          <HealthReportModule
            goals={goals}
            myFoods={myFoods}
            onRefreshShared={loadSharedData}
          />
        )}
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
