import { useState } from 'react';
import { Settings, X } from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import { CARD_SIZE_OPTIONS } from '../../utils/constants';
import styles from './SettingsPanel.module.css';

export default function SettingsPanel() {
  const { preferences } = useAppContext();
  const { preferences: prefs, setCardSize } = preferences;
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        className={styles.triggerBtn}
        onClick={() => setOpen(!open)}
        aria-label="设置"
        title="卡片大小与设置"
        aria-pressed={open}
      >
        <Settings size={20} />
      </button>

      {open && (
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <h3>设置</h3>
            <button className={styles.closeBtn} onClick={() => setOpen(false)} aria-label="关闭设置">
              <X size={18} />
            </button>
          </div>

          <div className={styles.section}>
            <label className={styles.label}>卡片大小</label>
            <div className={styles.optionGroup}>
              {CARD_SIZE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  className={`${styles.sizeOption} ${prefs.cardSize === opt.value ? styles.active : ''}`}
                  onClick={() => setCardSize(opt.value)}
                  aria-pressed={prefs.cardSize === opt.value}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
