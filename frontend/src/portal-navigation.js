// Scroll the actual target below the sticky header, rather than a fixed guessed offset.
export function focusPortalSection(id){
 const target=document.getElementById(id);if(!target)return false
 const header=document.querySelector('.topbar')
 const sticky=header&&getComputedStyle(header).position==='sticky'?header.getBoundingClientRect().height:0
 const top=Math.max(0,window.scrollY+target.getBoundingClientRect().top-sticky-16)
 const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches
 window.scrollTo({top,behavior:reduced?'instant':'smooth'})
 const heading=target.querySelector('h2,h3')||target
 if(!heading.hasAttribute('tabindex'))heading.setAttribute('tabindex','-1')
 heading.focus({preventScroll:true})
 return true
}
export function normalizePortalView(view,role,allowed){
 const candidate=view==='signed-timesheets'?'timesheet':view==='times'?'timesheet':view==='corrections'?'correction-inbox':view
 if(candidate==='reports'&&['owner','admin'].includes(role)&&allowed.includes('overview'))return 'overview'
 return allowed.includes(candidate)?candidate:null
}

/* Presentation only. The existing role-filtered navigation remains the authority.
   The fallback group prevents new authorized destinations from disappearing. */
const groups=[
 {label:'Tagesgeschäft',keys:['overview','attendance','schedule','time-off']},
 {label:'Arbeitszeiten',keys:['timesheet','stamp-log','times','my-hours','corrections','correction-inbox']},
 {label:'Personal & Dokumente',keys:['employees','mailbox','personnel','document-archive','daily-reports','reports']},
 {label:'Verwaltung',keys:['worksites','settings','private-audit']}
]
export function groupPortalNavigation(items){
 const visible=items.filter(item=>!item.hidden||item.key==='correction-inbox')
 const byKey=new Map(visible.map(item=>[item.key,item]))
 const grouped=groups.map(group=>({label:group.label,items:group.keys.map(key=>byKey.get(key)).filter(Boolean)})).filter(group=>group.items.length)
 const assigned=new Set(grouped.flatMap(group=>group.items.map(item=>item.key)))
 const extra=visible.filter(item=>!assigned.has(item.key))
 if(extra.length)grouped.push({label:'Weitere Bereiche',items:extra})
 return grouped
}
