import { useState } from 'react';
import { formatTokenBudget, parseTokenBudget, TOKEN_K, TOKEN_M } from '../services/ai_context';
import { useUiText } from '../i18n/uiText';

export function AiTokenBudget({ label, value, onChange, reply = false, max = 2 * TOKEN_M }: {
    label: string; value: number; onChange: (n: number) => void; reply?: boolean; max?: number;
}) {
    const { tr } = useUiText();
    const [editing, setEditing] = useState<string>();
    const levels = reply ? [1, 2, 4, 8, 16, 32] : [16, 32, 64, 128, 200, 256, 512, 1024, 2048];
    const min = levels[0] * TOKEN_K;
    const valid = Number.isSafeInteger(value) && value >= min && value <= max;
    const range = formatTokenBudget(min) + '–' + formatTokenBudget(max);
    return <div className="ck-ai-budget">
        <div>{label}<small>{valid ? value.toLocaleString('en-US') + ' tokens' : range}</small></div>
        <div>
            <input aria-label={label} aria-invalid={!valid} value={editing ?? (valid ? formatTokenBudget(value) : '')}
                placeholder={reply ? '8K' : '128K / 1M'} spellCheck={false}
                onChange={e => { setEditing(e.target.value); onChange(parseTokenBudget(e.target.value)); }}
                onBlur={() => { if (valid) setEditing(undefined); }}/>
            <select aria-label={label + tr('常用档位', ' presets')} value="" onChange={e => {
                if (e.target.value) {setEditing(undefined); onChange(Number(e.target.value));}
            }}>
                <option disabled value="">{tr('常用档位', 'Presets')}</option>
                {levels.map(k => k * TOKEN_K).filter(n => n <= max).map(n => <option key={n} value={n}>{formatTokenBudget(n)}</option>)}
            </select>
        </div>
        {!valid && <small role="alert">{tr('请输入 ', 'Enter ')}{range}{tr(' 之间的数值', ' tokens')}</small>}
    </div>;
}
