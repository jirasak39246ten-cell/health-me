import React, { Component, useEffect, useState, useCallback, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import DailyLogModule from './DailyLogModule.jsx';
import WorkoutModule from './WorkoutModule.jsx';
import HealthReportModule from './HealthReportModule.jsx';
import BodyProfileModule from './BodyProfileModule.jsx';
import MyFoodsModule from './MyFoodsModule.jsx';
import CoachPanel from './coach/CoachPanel.jsx';
import { useCoachData } from './coach/useCoachData.js';
import { getLocalDateString } from './supabaseClient.js';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error('[HealthMe ErrorBoundary]', error, info?.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-main">
          <div className="card">
            <h2 className="card-title">เกิดข้อผิดพลาด</h2>
            <p className="muted">{this.state.error?.message || 'Unknown error'}</p>
            <button
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              รีเฟรช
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

const PAGE_TITLES = {
  coach: 'โค้ชวันนี้',
  workout: 'ออกกำลังกาย',
  report: 'สรุปผล',
  foods: 'คลังเมนู',
  body: 'ข้อมูลร่างกาย'
};

function CoachTabView({ goals, myFoods, onOpenProfile }) {
  const today = getLocalDateString();
  const { ctx, loading, error, reload } = useCoachData({ date: today, goals, myFoods });

  const handleAddFood = async (food) => {
    if (!supabase || !food?.food_name) return;
    await supabase.from('meals').insert({
      log_date: today,
      meal_type: 'general',
      raw_text: food.food_name,
      food_name: food.food_name,
      calories: Math.round(Number(food.calories || 0)),
      protein_g: Number(food.protein_g || 0),
      carbs_g: Number(food.carbs_g || 0),
      fat_g: Number(food.fat_g || 0),
      is_edited: false
    });
    reload();
  };

  return (
    <CoachPanel
      ctx={ctx}
      loading={loading}
      error={error}
      onReload={reload}
      onAddFood={handleAddFood}
      onOpenProfile={onOpenProfile}
    />
  );
}

function App() {
  const [activeTab, setActiveTab] = useState('daily');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [goals, setGoals] = useState(DEFAULT_GOALS);
  const [myFoods, setMyFoods] = useState([]);
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [dbError, setDbError] = useState('');
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [pullDist, setPullDist] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const touchStartRef = useRef(null);
  const pullEligibleRef = useRef(false);
  const pullDistRef = useRef(0);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && drawerOpen) setDrawerOpen(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [drawerOpen]);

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
      setDbError(err.message || 'เชื่อมต่อไม่ได้');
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
      pullEligibleRef.current = false;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };

    const notepadEl = document.querySelector('.notepad-lines');
    const atTop =
      window.scrollY <= 0 && (!notepadEl || notepadEl.scrollTop <= 0);
    pullEligibleRef.current = atTop && !drawerOpen;
  };

  const handleTouchMove = (e) => {
    if (!pullEligibleRef.current || !touchStartRef.current) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    if (dy > 12 && dy > Math.abs(dx) * 1.4) {
      const dist = Math.min(110, Math.round(dy * 0.6));
      pullDistRef.current = dist;
      setPullDist(dist);
    } else if (dy <= 0) {
      pullDistRef.current = 0;
      setPullDist(0);
    }
  };

  const resetTouch = () => {
    pullDistRef.current = 0;
    setPullDist(0);
    pullEligibleRef.current = false;
    touchStartRef.current = null;
  };

  const handleTouchEnd = (e) => {
    const activeEl = document.activeElement;
    const isTyping =
      activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);

    if (pullEligibleRef.current && pullDistRef.current >= 62 && !isTyping) {
      setRefreshing(true);
      resetTouch();
      window.location.reload();
      return;
    }

    const start = touchStartRef.current;
    resetTouch();
    if (!start) return;

    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.4) return;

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
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={resetTouch}
    >
      {(pullDist > 15 || refreshing) && (
        <div className="ptr-indicator">
          {refreshing
            ? '↻ กำลังรีเฟรช...'
            : pullDist >= 62
              ? '↻ ปล่อยเพื่อรีเฟรช'
              : '↓ ดึงลงเพื่อรีเฟรช'}
        </div>
      )}
      <div
        className={`drawer-backdrop ${drawerOpen ? 'open' : ''}`}
        onClick={() => setDrawerOpen(false)}
      />
      <aside
        className={`drawer-panel ${drawerOpen ? 'open' : ''}`}
        aria-label="เมนู"
        aria-hidden={!drawerOpen}
      >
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
            <button
              type="button"
              className={`drawer-item ${activeTab === 'coach' ? 'active' : ''}`}
              onClick={() => selectTab('coach')}
            >
              <span>🤖</span>
              <span>โค้ชวันนี้</span>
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
              <span>สรุปผล</span>
            </button>
            <button
              type="button"
              className={`drawer-item ${activeTab === 'foods' ? 'active' : ''}`}
              onClick={() => selectTab('foods')}
            >
              <span>🍱</span>
              <span>คลังเมนู</span>
            </button>
            <button
              type="button"
              className={`drawer-item ${activeTab === 'body' ? 'active' : ''}`}
              onClick={() => selectTab('body')}
            >
              <span>🧮</span>
              <span>ข้อมูลร่างกาย</span>
            </button>
          </nav>
        </div>

        <div className="drawer-footer">
          <span className={`sync-badge ${syncStatus === 'connected' ? '' : 'offline'}`}>
            {syncStatus === 'connected' ? '● Synced' : '○ Setup'}
          </span>
        </div>
      </aside>

      <main className="app-main">
        {isOffline && (
          <div className="alert alert-warn">ไม่มีการเชื่อมต่ออินเทอร์เน็ต</div>
        )}
        {dbError && <div className="alert alert-error">{dbError}</div>}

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
            <h1 className="subpage-title">{PAGE_TITLES[activeTab]}</h1>
          </div>
        )}

        <ErrorBoundary key={activeTab}>
          {activeTab === 'daily' && (
            <DailyLogModule
              goals={goals}
              myFoods={myFoods}
              onRefreshShared={loadSharedData}
              onOpenMenu={() => setDrawerOpen(true)}
              onOpenCoach={() => selectTab('coach')}
            />
          )}

          {activeTab === 'coach' && (
            <CoachTabView
              goals={goals}
              myFoods={myFoods}
              onOpenProfile={() => selectTab('body')}
            />
          )}

          {activeTab === 'workout' && <WorkoutModule />}

          {activeTab === 'report' && (
            <HealthReportModule
              goals={goals}
              myFoods={myFoods}
              onRefreshShared={loadSharedData}
            />
          )}

          {activeTab === 'foods' && (
            <MyFoodsModule myFoods={myFoods} onRefreshShared={loadSharedData} />
          )}

          {activeTab === 'body' && (
            <BodyProfileModule
              goals={goals}
              myFoods={myFoods}
              onRefreshShared={loadSharedData}
            />
          )}
        </ErrorBoundary>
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
