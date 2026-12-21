import * as UIL from './uil.module.min.js';

/*const option= {
	textures:'M1',
	type:0.5,
	gender:0.5,

	MidEast:0,
	Asian:0,
	White:1,
	Black:0,
}*/

let ui

const genderWeights = [0.5,0.5]
const ethnicityWeights = [0,0,0,0]

export function initUI( renderer, scene, head, dirLight, rimLight, switchEnvmap ) {

	let colors = { 
    	content:'rgba(17,17,17,0.7)', bg:'none', text:'#eee', title:'#eee', 
	    backoff:'rgba(0,0,0,0.3)', back:'rgba(0,0,0,0.4)', radius:0, borderSize:1, border:'rgba(39,45,58,0.5)',
	    button:'rgba(0,0,0,0.2)', overoff :'rgba(39,45,58,0.4)', select:'rgba(39,45,58,1.0)', over : 'rgba(49,55,68,1.0)',
	    showOver:0, font:'Segoe UI', fontSize:13, fontWeight:'500', shadow:'none' 
    }

    ui = new UIL.Gui( { w:340, h:26, css:'left:12px; top:12px;', colors:colors, topClose: 'left' } )
    ui.content.style.borderRadius = '8px'
    ui.content.style.border = '1px solid #303030'

    ui.add( 'title',  { name:'Follow Camera', weight:'bold', align:'center', h:30 })

    ui.add( head, 'headFollowsCamera', { rename:'Head', mode:2 } )
    ui.add( head, 'eyesFollowCamera', { rename:'Eyes', mode:2 } )



    //ui.add( 'title',  { name:'Material setting', weight:'bold', align:'center', h:30 })

    //ui.add( 'button', { name:'reset', h:30 }).onChange( ()=>{ head.model.resetIdentity() })
    //ui.add( 'bool', { name:'Tour', h:30 }).onChange( (b)=>{ head.setExpressionTour(b) })

    /*ui.add( option, 'type', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ genderWeights[0] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })
    ui.add( option, 'gender', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ genderWeights[1] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })

    ui.add( option, 'MidEast', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ ethnicityWeights[0] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })
    ui.add( option, 'Asian', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ ethnicityWeights[1] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })
    ui.add( option, 'White', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ ethnicityWeights[2] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })
    ui.add( option, 'Black', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ ethnicityWeights[3] = v; head.sampleIdentity( genderWeights, ethnicityWeights, 1); })
       */

    Material( renderer, scene, head, dirLight, rimLight, switchEnvmap )
}

function Material(renderer, scene, head, dirLight, rimLight, switchEnvmap ){


	let m0 = head.skinMaterial
	const option = {
		envmap:'photo',
		textures:'M1',
		eyes:'01',
		distortion: m0.thicknessDistortionNode.value,
		ambient:m0.thicknessAmbientNode.value,
		attenuation:m0.thicknessAttenuationNode.value,
		power:m0.thicknessPowerNode.value,
		scale:m0.thicknessScaleNode.value,


		/*bloomThreshold: bloomPass.threshold.value,
        bloomStrength: bloomPass.strength.value,
        bloomRadius: bloomPass.radius.value,*/

	}

	let gi = ui.add('group', { name:'Setting', mark:'#FAEE1E', select:'#575317', h:30, open:true });
       


	gi.add( option, 'envmap', {  rename:'Environement', type:'selector', unselect:false, values:[ 'photo', 'tatami', 'tomoco', 'lobby', 'station' ], h:30 }).onChange((v)=>{ switchEnvmap(v) })

	gi.add( option, 'textures', {  rename:'Skin Texture', type:'selector', unselect:false, values:[ 'M1', 'M2', 'M3', 'M4', 'W1', 'W2', 'W3', 'W4' ], h:30 }).onChange((v)=>{ head.switchMap(v) })
	gi.add( option, 'eyes', {  rename:'Eyes Texture', type:'selector', unselect:false, values:[ '01', '02', '03', '04', '05', '06' ], h:30 }).onChange((v)=>{ head.switchEye(v) })


	gi.add( 'empty', { h:6 })

	const m = 2
    

    gi.add( renderer, 'toneMappingExposure', { rename:'Exposure', min:0, max:2, color:'#ff0', mode:m } )
	gi.add( scene, 'environmentIntensity', { rename:'Env Intensity', min:0, max:10, color:'#ff0', mode:m } )
	gi.add( dirLight, 'intensity', { rename:'key intensity',  min:0, max:10, color:'#ff0', mode:m } )
	gi.add( rimLight, 'intensity', { rename:'rim intensity',min:0, max:10, color:'#ff0', mode:m } )

	
	let gs = ui.add('group', { name:'Material SSS', mark:'#0ff', open:true })

	gs.add( option, 'distortion', { min:0, max:1, color:'#0ff', mode:m } ).onChange((v)=>{ m0.thicknessDistortionNode.value = v })
	gs.add( option, 'ambient', { min:0, max:2, color:'#0ff', mode:m } ).onChange((v)=>{ m0.thicknessAmbientNode.value = v })
	gs.add( option, 'attenuation', { min:0, max:2, color:'#0ff', mode:m } ).onChange((v)=>{ m0.thicknessAttenuationNode.value = v })
	gs.add( option, 'power', { min:0.01, max:5, color:'#0ff', mode:m } ).onChange((v)=>{ m0.thicknessPowerNode.value = v })
	gs.add( option, 'scale', { min:0, max:2, color:'#0ff', mode:m } ).onChange((v)=>{ m0.thicknessScaleNode.value = v })


	gs.add( m0, 'specularIntensity', { rename:'specular', min:0, max:5, color:'#fff', mode:m } )
	gs.add( m0, 'roughness', { min:0, max:1, color:'#fff', mode:m } )
	gs.add( m0, 'metalness', { min:0, max:1, color:'#fff', mode:m } )

	

	/*let gb = ui.add('group', { name:'Bloom', open:true })

	gb.add( option, 'bloomThreshold', { min:0, max:3, color:'#fff' } ).onChange((v)=>{ bloomPass.threshold.value = v })
	gb.add( option, 'bloomStrength', { min:0, max:3, color:'#fff' } ).onChange((v)=>{ bloomPass.strength.value = v })
	gb.add( option, 'bloomRadius', { min:0, max:1, color:'#fff' } ).onChange((v)=>{ bloomPass.radius.value = v })
	*/
    

}