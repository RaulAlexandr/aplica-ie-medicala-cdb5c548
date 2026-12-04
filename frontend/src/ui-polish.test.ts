import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { roleLabel } from './uiLabels';
import { clinicLocalToUtc } from './timezone';
function luminance(hex: string) {
 const c = [0,2,4].map(i => parseInt(hex.slice(i,i+2),16)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
 return c[0]*.2126+c[1]*.7152+c[2]*.0722;
}
function contrast(a: string,b: string) {
 const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x); return (hi+.05)/(lo+.05);
}
it('automation secondary text meets AA on selected background',()=>{
 const css=readFileSync(new URL('./automations/automations.css',import.meta.url),'utf8');
 const fg=css.match(/\.automation-rule-select small\{color:#([a-f0-9]{6})/)![1];
 const bg=css.match(/\.automation-rule-select\[aria-pressed=true\]\{background:#([a-f0-9]{6})/)![1];
 expect(contrast(fg,bg)).toBeGreaterThanOrEqual(4.5);
 expect(contrast(fg,'ffffff')).toBeGreaterThanOrEqual(4.5);
});
it('badge small text meets AA',()=>{
 const css=readFileSync(new URL('./collab/collab.css',import.meta.url),'utf8');
 const badge=css.match(/\.collab-badge\{([^}]+)/)![1];
 expect(badge).toContain('color:#fff;');
 expect(contrast(badge.match(/background:#([a-f0-9]{6})/)![1],'ffffff')).toBeGreaterThanOrEqual(4.5);
});
it.each(Object.entries({clinic_manager:'Manager',administrator:'Administrator',doctor:'Medic',assistant:'Asistent',reception:'Recepție'}))('role %s is Romanian',(value,label)=>expect(roleLabel(value)).toBe(label));
it('DST errors are Romanian and explicit occurrences preserve UTC semantics',()=>{
 expect(()=>clinicLocalToUtc('invalid','Europe/Bucharest')).toThrow('Introdu o dată');
 expect(()=>clinicLocalToUtc('2026-03-29T03:30','Europe/Bucharest')).toThrow('nu există');
 expect(()=>clinicLocalToUtc('2026-10-25T03:30','Europe/Bucharest')).toThrow('ambiguă');
 expect(clinicLocalToUtc('2026-10-25T03:30','Europe/Bucharest',0)).toBe('2026-10-25T00:30:00.000Z');
 expect(clinicLocalToUtc('2026-10-25T03:30','Europe/Bucharest',1)).toBe('2026-10-25T01:30:00.000Z');
});
it.each(['f5f7f9', 'dcece9', 'e4f1ee'])('collaboration secondary text meets AA on #%s', background => {
 const css=readFileSync(new URL('./collab/collab.css',import.meta.url),'utf8');
 const foreground=css.match(/\.collab-message small\{color:#([a-f0-9]{6})/)![1];
 const conversation=css.match(/\.collab-conversation small\{[^}]*color:#([a-f0-9]{6})/)![1];
 expect(contrast(foreground,background)).toBeGreaterThanOrEqual(4.5);
 expect(contrast(conversation,background)).toBeGreaterThanOrEqual(4.5);
});
