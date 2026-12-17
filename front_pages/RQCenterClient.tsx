import React, { useState } from 'react';

const RQCenterClient: React.FC = () => {
  const [activeNav, setActiveNav] = useState('control');
  const [activeTab, setActiveTab] = useState('remote-push');

  const navItems = [
    { key: 'home', label: '首页' },
    { key: 'control', label: '控制中心' },
    { key: 'app-center', label: '应用中心', disabled: true },
    { key: 'tools', label: '快捷工具' },
    { key: 'launcher', label: '项目启动器' },
  ];

  const tabs = [
    { key: 'control', label: '控制中心' },
    { key: 'remote-push', label: '远程推送' },
    { key: 'cmd', label: '命令管理' },
  ];

  const cards = [
    {
      title: '推送向导',
      desc: '选择客户端、命令进行推送',
      icon: (
        <svg viewBox="0 0 24 24">
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16v4" />
          <path d="M12 7.5v5M9.5 10h5" />
        </svg>
      ),
    },
    {
      title: '推送列表',
      desc: '检查添加到推送列表的任务',
      icon: (
        <svg viewBox="0 0 24 24">
          <line x1="8.5" y1="7" x2="19.5" y2="7" />
          <line x1="8.5" y1="12" x2="19.5" y2="12" />
          <line x1="8.5" y1="17" x2="19.5" y2="17" />
          <circle cx="4.5" cy="7" r="1.1" fill="#182842" stroke="none" />
          <circle cx="4.5" cy="12" r="1.1" fill="#182842" stroke="none" />
          <circle cx="4.5" cy="17" r="1.1" fill="#182842" stroke="none" />
        </svg>
      ),
    },
  ];

  return (
    <div
      style={{
        '--base-h': '960',
        '--s': 'calc(100vh / var(--base-h))',
        '--purple-user': '#d6bce1',
        '--blue-active-bg': '#e3edfc',
        '--blue-active-text': '#295896',
        '--bg': '#ffffff',
        '--bg-card': '#f4f5f7',
        '--bg-nav-hover': '#eef2fc',
        '--text-main': '#1c1c1c',
        '--text-secondary': '#555555',
        '--text-muted': '#a0a0a0',
        '--divider': '#e7e7e7',
        '--radius-xl': 'calc(22 * var(--s))',
        '--radius-lg': 'calc(16 * var(--s))',
        '--gap-sm': 'calc(7 * var(--s))',
        '--gap-md': 'calc(12 * var(--s))',
        '--gap-lg': 'calc(18 * var(--s))',
        '--fs-xs': 'clamp(12px, calc(12 * var(--s)), 13px)',
        '--fs-sm': 'clamp(13px, calc(13.5 * var(--s)), 14px)',
        '--fs-base': 'clamp(14px, calc(14.5 * var(--s)), 15px)',
        '--fs-lg': 'clamp(16px, calc(17 * var(--s)), 19px)',
        '--fs-xl': 'clamp(23px, calc(25 * var(--s)), 27px)',
        '--lh-tight': '1.2',
        '--lh-normal': '1.4',
        '--transition': '0.15s ease',
      } as React.CSSProperties}
    >
      <style>{`
        * {
          margin: 0;
          padding: 0;
          box-sizing: border-box;
          -webkit-font-smoothing: antialiased;
        }
        html, body, #root {
          width: 100%;
          height: 100%;
          overflow: hidden;
          background: var(--bg);
          font-family: "Segoe UI", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
        }
        .app-window {
          position: relative;
          width: 100vw;
          height: 100vh;
          display: flex;
          background: var(--bg);
          overflow: hidden;
          min-height: 520px;
        }
        .window-controls {
          position: absolute;
          top: calc(9 * var(--s));
          right: calc(10 * var(--s));
          display: flex;
          align-items: center;
          gap: calc(16 * var(--s));
          z-index: 20;
        }
        .window-controls svg {
          width: calc(9.5 * var(--s));
          height: calc(9.5 * var(--s));
          stroke: #333;
          stroke-width: 1.3;
          cursor: pointer;
        }
        .sidebar {
          width: minmax(195px, calc(205 * var(--s)));
          height: 100%;
          padding: calc(24 * var(--s)) var(--gap-md) 0 var(--gap-md);
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: var(--gap-sm);
          margin-bottom: calc(18 * var(--s));
        }
        .brand-logo {
          width: calc(36 * var(--s));
          height: calc(36 * var(--s));
          flex-shrink: 0;
        }
        .brand-text h1 {
          font-size: var(--fs-lg);
          font-weight: 700;
          color: var(--text-main);
          line-height: var(--lh-tight);
        }
        .brand-text span {
          display: block;
          margin-top: calc(3 * var(--s));
          font-size: var(--fs-xs);
          color: var(--text-secondary);
        }
        .user-badge {
          width: 100%;
          padding: calc(11 * var(--s)) calc(18 * var(--s));
          background: var(--purple-user);
          border-radius: var(--radius-xl);
          display: flex;
          align-items: center;
          gap: calc(9 * var(--s));
          color: #2c2c2c;
          font-size: var(--fs-base);
          font-weight: 600;
          cursor: pointer;
          flex-shrink: 0;
        }
        .user-badge svg {
          width: calc(17 * var(--s));
          height: calc(17 * var(--s));
          flex-shrink: 0;
        }
        .divider {
          width: 100%;
          height: 1px;
          background: var(--divider);
          margin: calc(16 * var(--s)) 0;
        }
        .nav-list {
          list-style: none;
          display: flex;
          flex-direction: column;
          gap: calc(3 * var(--s));
        }
        .nav-item {
          width: 100%;
          padding: calc(10 * var(--s)) calc(15 * var(--s));
          border-radius: var(--radius-xl);
          display: flex;
          align-items: center;
          gap: calc(11 * var(--s));
          font-size: var(--fs-base);
          font-weight: 500;
          color: var(--text-main);
          cursor: pointer;
          transition: background var(--transition);
        }
        .nav-item:hover:not(.disabled):not(.active) {
          background-color: var(--bg-nav-hover);
        }
        .nav-item svg {
          width: calc(17 * var(--s));
          height: calc(17 * var(--s));
          flex-shrink: 0;
        }
        .nav-item.active {
          background-color: var(--blue-active-bg);
          color: var(--blue-active-text);
        }
        .nav-item.disabled {
          color: var(--text-muted);
          cursor: default;
        }
        .nav-item.disabled svg {
          opacity: 0.42;
        }
        .main-content {
          flex: 1;
          height: 100%;
          padding: calc(24 * var(--s)) calc(var(--gap-lg)) 0 calc(var(--gap-md));
          display: flex;
          flex-direction: column;
          overflow-y: auto;
        }
        .top-tabs {
          display: flex;
          align-items: center;
          gap: calc(9 * var(--s));
          margin-bottom: calc(16 * var(--s));
        }
        .tab-item {
          font-size: var(--fs-sm);
          font-weight: 500;
          color: var(--blue-active-text);
          padding: calc(8 * var(--s)) calc(16 * var(--s));
          border-radius: 999px;
          cursor: pointer;
          background: transparent;
        }
        .tab-item.active {
          background-color: var(--blue-active-bg);
          font-weight: 600;
        }
        .hero-banner {
          position: relative;
          width: 100%;
          height: calc(190 * var(--s));
          border-radius: var(--radius-xl);
          overflow: hidden;
          margin-bottom: calc(20 * var(--s));
          flex-shrink: 0;
          background: linear-gradient(120deg, #274366, #588fc0, #e2c6b5);
        }
        .banner-text {
          position: absolute;
          left: calc(30 * var(--s));
          bottom: calc(24 * var(--s));
          color: #ffffff;
          z-index: 2;
        }
        .banner-text h2 {
          font-size: var(--fs-xl);
          font-weight: 700;
          margin-bottom: calc(5 * var(--s));
          line-height: var(--lh-tight);
        }
        .banner-text p {
          font-size: var(--fs-sm);
          color: rgba(255, 255, 255, 0.91);
          line-height: var(--lh-normal);
        }
        .cards-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: calc(14 * var(--s));
          width: 100%;
        }
        .feature-card {
          padding: calc(20 * var(--s));
          background-color: var(--bg-card);
          border-radius: var(--radius-xl);
          display: flex;
          align-items: center;
          gap: calc(14 * var(--s));
          cursor: pointer;
          transition: background var(--transition);
        }
        .feature-card:hover {
          background-color: #eceef2;
        }
        .card-icon {
          width: calc(44 * var(--s));
          height: calc(44 * var(--s));
          border-radius: 50%;
          background-color: var(--blue-active-bg);
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .card-icon svg {
          width: calc(20 * var(--s));
          height: calc(20 * var(--s));
          stroke: var(--blue-active-text);
          fill: none;
          stroke-width: 2;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
        .card-info h3 {
          font-size: var(--fs-lg);
          font-weight: 700;
          color: var(--text-main);
          margin-bottom: calc(3 * var(--s));
          line-height: var(--lh-tight);
        }
        .card-info p {
          font-size: var(--fs-xs);
          color: var(--text-secondary);
          line-height: var(--lh-normal);
        }
      `}</style>

      <div className="app-window">
        <div className="window-controls" aria-label="窗口控制">
          <svg viewBox="0 0 12 12" aria-label="最小化">
            <line x1="0.5" y1="6" x2="11.5" y2="6" />
          </svg>
          <svg viewBox="0 0 12 12" aria-label="最大化">
            <rect x="1" y="1" width="10" height="10" rx="1" />
          </svg>
          <svg viewBox="0 0 12 12" aria-label="关闭">
            <line x1="1" y1="1" x2="11" y2="11" />
            <line x1="11" y1="1" x2="1" y2="11" />
          </svg>
        </div>

        <aside className="sidebar">
          <div className="brand">
            <svg className="brand-logo" viewBox="0 0 52 52" fill="none">
              <g stroke="#6f4ee6" strokeWidth="3.2" fill="none">
                <ellipse cx="26" cy="26" rx="19" ry="7.8" transform="rotate(0 26 26)" />
                <ellipse cx="26" cy="26" rx="19" ry="7.8" transform="rotate(36 26 26)" />
                <ellipse cx="26" cy="26" rx="19" ry="7.8" transform="rotate(72 26 26)" />
                <ellipse cx="26" cy="26" rx="19" ry="7.8" transform="rotate(108 26 26)" />
                <ellipse cx="26" cy="26" rx="19" ry="7.8" transform="rotate(144 26 26)" />
              </g>
              <circle cx="26" cy="26" r="4.2" fill="#6f4ee6" />
              <circle cx="26" cy="26" r="1.7" fill="#ffffff" />
            </svg>
            <div className="brand-text">
              <h1>RQ Center Client</h1>
              <span>BETA V 2024.2.9</span>
            </div>
          </div>

          <div className="user-badge" aria-label="用户信息">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="10.5" fill="#ffffff" />
              <circle cx="12" cy="9.2" r="3.2" fill="#d6bce1" />
              <path d="M6.2 18.8c1.3-2.6 3.3-3.9 5.8-3.9s4.5 1.3 5.8 3.9" fill="#d6bce1" />
            </svg>
            <span>老王 (管理员)</span>
          </div>

          <div className="divider" />

          <ul className="nav-list">
            {navItems.map((item) => (
              <li
                key={item.key}
                className={`nav-item ${item.disabled ? 'disabled' : ''} ${activeNav === item.key ? 'active' : ''}`}
                onClick={() => {
                  if (!item.disabled) setActiveNav(item.key);
                }}
              >
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </aside>

        <main className="main-content">
          <div className="top-tabs">
            {tabs.map((tab) => (
              <div
                key={tab.key}
                className={`tab-item ${activeTab === tab.key ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </div>
            ))}
          </div>

          <div className="hero-banner">
            <div className="banner-text">
              <h2>远程推送</h2>
              <p>更方便的管理客户机，只需一键推送</p>
            </div>
          </div>

          <div className="cards-grid">
            {cards.map((card, idx) => (
              <div key={idx} className="feature-card">
                <div className="card-icon">{card.icon}</div>
                <div className="card-info">
                  <h3>{card.title}</h3>
                  <p>{card.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
};

export default RQCenterClient;
