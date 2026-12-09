import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import { SidebarProvider, Sidebar, SidebarContent, SidebarTrigger } from '../src/components/ui/sidebar';
import { NavMain } from '../src/components/sidebar/nav-main';
import { LearnMoreExpandedPanel } from '../src/components/learn-more/LearnMoreExpandedPanel';
import { Cable, MessageCircle, FlaskConical, Network, Users } from 'lucide-react';
function Preview() {
 const [panel, setPanel] = useState<string | null>(null);
 const [rect, setRect] = useState<DOMRect | null>(null);
 const [active, setActive] = useState('/evaluate');
 const learnMore = {onExpand: (id: string, source?: DOMRect | null) => {setPanel(id); setRect(source ?? null);}};
 const items = [{title:'User Testing',url:'/user-testing',icon:Users},{title:'Swarms',url:'/swarms',icon:Network},{title:'Evaluate',url:'/evaluate',icon:FlaskConical}];
 return <SidebarProvider style={{'--sidebar-width':'12rem'} as React.CSSProperties}>
 <Sidebar collapsible="icon"><SidebarContent><div className="p-4 font-semibold">MCPJam</div><NavMain label="Explore" items={[{title:'Connect',url:'/servers',icon:Cable},{title:'Playground',url:'/playground',icon:MessageCircle}]} learnMore={learnMore}/><NavMain label="Measure" items={items.map(x=>({...x,isActive:x.url===active}))} onItemClick={setActive} learnMore={learnMore}/></SidebarContent></Sidebar>
 <main className="flex-1 bg-background p-8 text-foreground"><SidebarTrigger/><div className="mx-auto max-w-xl pt-16"><p className="text-sm text-muted-foreground mb-3">LOCAL COMPONENT PREVIEW</p><h1 className="text-2xl font-semibold mb-4">Explore the new sidebar cards</h1><p>Hover over User Testing, Swarms, or Evaluate. Click the video preview to open the full video modal.</p><button className="mt-6 border border-border rounded-md px-3 py-2" onClick={()=>document.documentElement.classList.toggle('dark')}>Toggle light / dark</button></div></main>
 {panel && <LearnMoreExpandedPanel tabId={panel} sourceRect={rect} onClose={()=>setPanel(null)}/>}
 </SidebarProvider>;
}
createRoot(document.getElementById('root')!).render(<Preview/>);
