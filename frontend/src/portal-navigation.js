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
