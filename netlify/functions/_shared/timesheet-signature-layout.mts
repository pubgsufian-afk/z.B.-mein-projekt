// A4 points: leave the left half for administration remarks.
export const signatureScale=.85
export const signatureBox={x:345,y:40,width:238,height:113.05}
export const signatureSubject='HABUN personal signature v3'
export const signatureX=(oldX:number)=>signatureBox.x+(oldX-157.5)*signatureScale
export const signatureY=(oldY:number)=>signatureBox.y+(oldY-40)*signatureScale
