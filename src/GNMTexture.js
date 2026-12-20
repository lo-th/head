import * as THREE from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';


export const textures = {}
export const MT = 'M1'

export class GNMTexture {

	constructor( renderer, isMobile = false ){

		this.renderer = renderer;
		this.isMobile = isMobile;
	    
	}

	initKtx2(){

		this.ktx2 = new KTX2Loader().setPath( './assets/textures/terrain/' ).detectSupport( this.renderer );
	    this.ktx2.setTranscoderPath('./assets/basis/');

	}

	async loadEnvmap( name ){

		const hdrLoader = new HDRLoader().setPath( './assets/equirectangular/' )//.setCrossOrigin('anonymous')
		let t = await hdrLoader.loadAsync( name + '.hdr' );
        t.mapping = THREE.EquirectangularReflectionMapping;
        return t;

	}

	async loadEye( N ){

		if(textures['eye'+N+'_c']) return true

		const loader = new THREE.TextureLoader().setCrossOrigin('anonymous').setPath( './assets/textures/' )

		const tmp = [
			'eye/eye'+N+'_c', 'eye/eye'+N+'_n'
		]

		const tmpPool = []
		const tmpName = []

		let i = tmp.length, url, name, type, t

		while( i-- ){

			url = tmp[i]
			if(url.lastIndexOf('.') !== -1 ){
				type = url.substring( url.lastIndexOf('.')+1 );
				url = url.substring( 0, url.lastIndexOf('.') );
			}else{
				type = 'jpg'	
			}
			
			name = url.substring( url.lastIndexOf('/')+1 );

			

			tmpName.push(name)

			switch(type){
				case 'jpg': case 'png':
					tmpPool.push( loader.loadAsync( url + '.' + type ) )
				break;
				case 'ktx2':
					if(!this.ktx2) this.initKtx2()
					tmpPool.push( this.ktx2.loadAsync( url + '.' + type ) )
				break;
			}
			
		}

		const result = await Promise.all( tmpPool );

		i = tmp.length
		while( i-- ){
			name = tmpName[i]
			type = name.substring( name.lastIndexOf('_') + 1 );
			t = result[i];

			if( type ===  'c' || type ===  'sss'){ 
				t.colorSpace = THREE.SRGBColorSpace;
			}

			t.flipY = true;
	        t.anisotropy = 8;

	        // The atlas wraps horizontally: u=0 and u=1 are the same line down the
	        // back of the head. Repeating in s means a filter tap that falls off
	        // one edge fetches the texel that really does sit next to it on the
	        // head, instead of clamping and smearing the edge along the seam. v
	        // does not wrap - that would fold the neck onto the scalp.

	        //t.wrapS = THREE.RepeatWrapping;
	        //t.wrapT = THREE.ClampToEdgeWrapping;

			textures[name] = t

		}


		// dispose ktx on end
		if(this.ktx2){
			this.ktx2.dispose()
			this.ktx2 = null;
		}

		return true

	}

	async loadSkin( N ){

		if(textures['skin'+N+'_c']) return true

		const loader = new THREE.TextureLoader().setCrossOrigin('anonymous').setPath( './assets/textures/' )

		const tmp = [
			'head/skin'+N+'_c', 'head/skin'+N+'_n', 'head/skin'+N+'_r', 'head/skin'+N+'_s', 'head/skin'+N+'_sss',
		]

		const tmpPool = []
		const tmpName = []

		let i = tmp.length, url, name, type, t

		while( i-- ){

			url = tmp[i]
			if(url.lastIndexOf('.') !== -1 ){
				type = url.substring( url.lastIndexOf('.')+1 );
				url = url.substring( 0, url.lastIndexOf('.') );
			}else{
				type = 'jpg'	
			}
			
			name = url.substring( url.lastIndexOf('/')+1 );

			

			tmpName.push(name)

			switch(type){
				case 'jpg': case 'png':
					tmpPool.push( loader.loadAsync( url + '.' + type ) )
				break;
				case 'ktx2':
					if(!this.ktx2) this.initKtx2()
					tmpPool.push( this.ktx2.loadAsync( url + '.' + type ) )
				break;
			}
			
		}

		const result = await Promise.all( tmpPool );

		i = tmp.length
		while( i-- ){
			name = tmpName[i]
			type = name.substring( name.lastIndexOf('_') + 1 );
			t = result[i];

			if( type ===  'c' || type ===  'sss'){ 
				t.colorSpace = THREE.SRGBColorSpace;
			}

			t.flipY = true;
	        t.anisotropy = 8;

	        // The atlas wraps horizontally: u=0 and u=1 are the same line down the
	        // back of the head. Repeating in s means a filter tap that falls off
	        // one edge fetches the texel that really does sit next to it on the
	        // head, instead of clamping and smearing the edge along the seam. v
	        // does not wrap - that would fold the neck onto the scalp.

	        //t.wrapS = THREE.RepeatWrapping;
	        //t.wrapT = THREE.ClampToEdgeWrapping;

			textures[name] = t

		}


		// dispose ktx on end
		if(this.ktx2){
			this.ktx2.dispose()
			this.ktx2 = null;
		}

		return true

	}

	async loadTexture(){

		const loader = new THREE.TextureLoader().setCrossOrigin('anonymous').setPath( './assets/textures/' )

		const tmp = [
			'head/skin'+MT+'_c', 'head/skin'+MT+'_n', 'head/skin'+MT+'_r', 'head/skin'+MT+'_s', 'head/skin'+MT+'_sss',
			
			'skin_ao.png', 'eye/eye01_c.jpg', 'eye/eye01_n.jpg', 'tongue_c.png', 'tongue_n.png', 'mouth_c.png', 'mouth_n.png', 
		]

		const tmpPool = []
		const tmpName = []

		let i = tmp.length, url, name, type, t

		while( i-- ){

			url = tmp[i]
			if(url.lastIndexOf('.') !== -1 ){
				type = url.substring( url.lastIndexOf('.')+1 );
				url = url.substring( 0, url.lastIndexOf('.') );
			}else{
				type = 'jpg'	
			}
			
			name = url.substring( url.lastIndexOf('/')+1 );

			

			tmpName.push(name)

			switch(type){
				case 'jpg': case 'png':
					tmpPool.push( loader.loadAsync( url + '.' + type ) )
				break;
				case 'ktx2':
					if(!this.ktx2) this.initKtx2()
					tmpPool.push( this.ktx2.loadAsync( url + '.' + type ) )
				break;
			}
			
		}

		const result = await Promise.all( tmpPool );

		i = tmp.length
		while( i-- ){
			name = tmpName[i]
			type = name.substring( name.lastIndexOf('_') + 1 );
			t = result[i];

			if( type ===  'c' || type ===  'sss'){ 
				t.colorSpace = THREE.SRGBColorSpace;
			}

			t.flipY = true;
	        t.anisotropy = 8;

	        // The atlas wraps horizontally: u=0 and u=1 are the same line down the
	        // back of the head. Repeating in s means a filter tap that falls off
	        // one edge fetches the texel that really does sit next to it on the
	        // head, instead of clamping and smearing the edge along the seam. v
	        // does not wrap - that would fold the neck onto the scalp.

	        //t.wrapS = THREE.RepeatWrapping;
	        //t.wrapT = THREE.ClampToEdgeWrapping;

			textures[name] = t

		}


		// dispose ktx on end
		if(this.ktx2){
			this.ktx2.dispose()
			this.ktx2 = null;
		}




	}




}