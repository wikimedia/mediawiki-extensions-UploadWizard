/**
 * Represents the upload -- in its local and remote state. (Possibly those could be separate objects too...)
 * This is our 'model' object if we are thinking MVC. Needs to be better factored, lots of feature envy with the UploadWizard
 * states:
 *   'new' 'transporting' 'transported' 'metadata' 'stashed' 'details' 'submitting-details' 'complete' 'error'
 *
 * should fork this into two -- local and remote, e.g. filename
 *
 * @param uw
 */
// eslint-disable-next-line no-unused-vars
( function ( uw ) {
	/**
	 * Constructor for objects representing uploads. The workhorse of this entire extension.
	 *
	 * The upload knows nothing of other uploads. It manages its own interface, and transporting its own data, to
	 * the server.
	 *
	 * Upload objects are usually created without a file, they are just associated with a form.
	 * There is an "empty" fileInput which is invisibly floating above certain buttons in the interface, like "Add a file". When
	 * this fileInput gets a file, this upload becomes 'filled'.
	 *
	 * @class
	 * @mixes OO.EventEmitter
	 * @param {uw.controller.Step} controller
	 * @param {File} file
	 */
	mw.UploadWizardUpload = function MWUploadWizardUpload( controller, file ) {
		OO.EventEmitter.call( this );

		this.index = mw.UploadWizardUpload.prototype.count;
		mw.UploadWizardUpload.prototype.count++;

		this.controller = controller;
		this.api = controller.api;
		this.file = file;
		this.state = 'new';
		this.imageinfo = {};
		this.title = undefined;
		this.thumbnailPromise = {};

		this.fileKey = undefined;

		// this should be moved to the interface, if we even keep this
		this.transportWeight = 1; // default all same

		// details
		this.ui = new mw.UploadWizardUploadInterface( this )
			.connect( this, {
				/*
				 * This may be confusing!
				 * This object also has a `remove` method, which will also be
				 * called when an upload is removed. But an upload can be
				 * removed for multiple reasons (one being clicking the "remove"
				 * button, which triggers this event - but another could be
				 * removing faulty uploads).
				 * To simplify things, we'll always initiate the remove from the
				 * controllers, so we'll relay this event to the controllers,
				 * which will then eventually come back to call `remove` on this
				 * object.
				 */
				'upload-removed': [ 'emit', 'remove-upload' ],
				'upload-retried': [ 'emit', 'retry-upload' ]
			} );

		if ( file.licenseName ) {
			this.ui.setLicenseText( file.licenseName );
		}
	};

	OO.mixinClass( mw.UploadWizardUpload, OO.EventEmitter );

	// Upload handler
	mw.UploadWizardUpload.prototype.uploadHandler = null;

	// increments with each upload
	mw.UploadWizardUpload.prototype.count = 0;

	/**
	 * start
	 *
	 * @return {jQuery.Promise}
	 */
	mw.UploadWizardUpload.prototype.start = function () {
		// handler -- usually ApiUploadFormDataHandler
		this.handler = this.getUploadHandler();
		return this.handler.start();
	};

	/**
	 * Remove this upload. n.b. we trigger a removeUpload this is usually triggered from
	 */
	mw.UploadWizardUpload.prototype.remove = function () {
		// remove the div that passed along the trigger
		this.ui.$div.remove();

		this.state = 'aborted';
	};

	/**
	 * Reset this upload's state and re-queue it for retry.
	 */
	mw.UploadWizardUpload.prototype.retry = function () {
		this.state = 'new';
		this.ui.clearStatus();
		this.ui.removeRetryButton();
		this.controller.queueUpload( this );

		// This is idempotent and can be called multiple times.
		this.controller.startQueuedUploads();
	};

	/**
	 * Wear our current progress, for observing processes to see
	 *
	 * @param {number} fraction
	 */
	mw.UploadWizardUpload.prototype.setTransportProgress = function ( fraction ) {
		if ( this.state === 'aborted' ) {
			// We shouldn't be transporting anything anymore.
			return;
		}
		this.state = 'transporting';
		this.transportProgress = fraction;
		this.ui.$div.trigger( 'transportProgressEvent' );
	};

	/**
	 * Stop the upload -- we have failed for some reason
	 *
	 * @param {string} code Error code from API
	 * @param {string} html Error message
	 * @param {jQuery} [$additionalStatus]
	 */
	mw.UploadWizardUpload.prototype.setError = function ( code, html, $additionalStatus ) {
		if ( this.state === 'aborted' ) {
			// There's no point in reporting an error anymore.
			return;
		}
		this.state = 'error';
		this.transportProgress = 0;
		this.ui.showError( code, html, $additionalStatus );

		this.ui.showRetryButton();
	};

	/**
	 * Called from any upload success condition
	 *
	 * @param {Object} result -- result of AJAX call
	 */
	mw.UploadWizardUpload.prototype.setSuccess = function ( result ) {
		this.state = 'transported';
		this.transportProgress = 1;

		this.ui.setStatus( 'mwe-upwiz-getting-metadata' );

		this.extractUploadInfo( result.upload );
		this.state = 'stashed';
		this.ui.showStashed();

		this.emit( 'success' );
		// check all uploads, if they're complete, show the next button
		// TODO Make wizard connect to 'success' event
		this.controller.showNext();
	};

	/**
	 * Get just the filename.
	 *
	 * @return {string}
	 */
	mw.UploadWizardUpload.prototype.getFilename = function () {
		if ( this.file.fileName ) {
			return this.file.fileName;
		} else {
			// this property has a different name in FF vs Chrome.
			return this.file.name;
		}
	};

	/**
	 * Get the basename of a path.
	 * For error conditions, returns the empty string.
	 *
	 * @return {string} basename
	 */
	mw.UploadWizardUpload.prototype.getBasename = function () {
		const path = this.getFilename();

		if ( path === undefined || path === null ) {
			return '';
		}

		// find index of last path separator in the path, add 1. (If no separator found, yields 0)
		// then take the entire string after that.
		return path.slice( Math.max( path.lastIndexOf( '/' ), path.lastIndexOf( '\\' ) ) + 1 );
	};

	/**
	 * Sanitize and set the title of the upload.
	 *
	 * @param {string} title Unsanitized title.
	 */
	mw.UploadWizardUpload.prototype.setTitle = function ( title ) {
		this.title = mw.Title.newFromFileName( title );
	};

	/**
	 * Extract some JPEG metadata that we need to render thumbnails (EXIF rotation mostly).
	 *
	 * For JPEGs, we use the JsJpegMeta library in core to extract metadata,
	 * including EXIF tags. This is done asynchronously once each file has been
	 * read.
	 *
	 * For all other file types, we don't need or want to run this, and this function does nothing.
	 *
	 * @private
	 * @return {jQuery.Promise} A promise, resolved when we're done
	 */
	mw.UploadWizardUpload.prototype.extractMetadataFromJpegMeta = function () {
		const deferred = $.Deferred();
		if ( this.file && this.file.type === 'image/jpeg' ) {
			const binReader = new FileReader();
			binReader.onerror = () => {
				deferred.resolve();
			};
			binReader.onload = () => {
				let binStr, arr, i, meta;
				if ( binReader.result === null ) {
					// Contrary to documentation, this sometimes fires for unsuccessful loads (T136235)
					deferred.resolve();
					return;
				}
				if ( typeof binReader.result === 'string' ) {
					binStr = binReader.result;
				} else {
					// Array buffer; convert to binary string for the library.
					arr = new Uint8Array( binReader.result );
					binStr = '';
					for ( i = 0; i < arr.byteLength; i++ ) {
						binStr += String.fromCharCode( arr[ i ] );
					}
				}
				try {
					const jpegmeta = require( 'mediawiki.libs.jpegmeta' );
					meta = jpegmeta( binStr, this.file.fileName );
					// eslint-disable-next-line camelcase, no-underscore-dangle
					meta._binary_data = null;
				} catch ( e ) {
					meta = null;
				}
				this.extractMetadataFromJpegMetaCallback( meta );
				deferred.resolve();
			};
			if ( 'readAsBinaryString' in binReader ) {
				binReader.readAsBinaryString( this.file );
			} else if ( 'readAsArrayBuffer' in binReader ) {
				binReader.readAsArrayBuffer( this.file );
			}
		} else {
			deferred.resolve();
		}
		return deferred.promise();
	};

	/**
	 * Map fields from jpegmeta's metadata return into our format (which is more like the imageinfo returned from the API
	 *
	 * @param {Object} meta As returned by jpegmeta
	 */
	mw.UploadWizardUpload.prototype.extractMetadataFromJpegMetaCallback = function ( meta ) {
		let pixelHeightDim, pixelWidthDim, degrees;

		if ( meta !== undefined && meta !== null && typeof meta === 'object' ) {
			if ( this.imageinfo.metadata === undefined ) {
				this.imageinfo.metadata = {};
			}
			if ( meta.tiff && meta.tiff.Orientation ) {
				this.imageinfo.metadata.orientation = meta.tiff.Orientation.value;
			}
			if ( meta.general ) {
				pixelHeightDim = 'height';
				pixelWidthDim = 'width';
				// this must be called after orientation is set above. If no orientation set, defaults to 0
				degrees = this.getOrientationDegrees();

				// jpegmeta reports pixelHeight & width
				if ( degrees === 90 || degrees === 270 ) {
					pixelHeightDim = 'width';
					pixelWidthDim = 'height';
				}
				if ( meta.general.pixelHeight ) {
					this.imageinfo[ pixelHeightDim ] = meta.general.pixelHeight.value;
				}
				if ( meta.general.pixelWidth ) {
					this.imageinfo[ pixelWidthDim ] = meta.general.pixelWidth.value;
				}
			}
		}
	};

	/**
	 * Accept the result from a successful API upload transport, and fill our own info
	 *
	 * @param {Object} resultUpload The JSON object from a successful API upload result.
	 */
	mw.UploadWizardUpload.prototype.extractUploadInfo = function ( resultUpload ) {
		if ( resultUpload.filekey ) {
			this.fileKey = resultUpload.filekey;
		}

		if ( resultUpload.imageinfo ) {
			this.extractImageInfo( resultUpload.imageinfo );
		} else if ( resultUpload.stashimageinfo ) {
			this.extractImageInfo( resultUpload.stashimageinfo );
		}

	};

	/**
	 * Extract image info into our upload object
	 * Image info is obtained from various different API methods
	 * This may overwrite metadata obtained from FileReader.
	 *
	 * `this.imageinfo.metadata` is built from `commonmetadata`, the EXIF-keyed
	 * metadata of every file format. The raw `metadata` is format-specific
	 * (e.g. nested under `media-metadata` for WebP) and is ignored (T446503).
	 *
	 * @param {Object} imageinfo JSON object obtained from API result.
	 */
	mw.UploadWizardUpload.prototype.extractImageInfo = function ( imageinfo ) {
		for ( const key in imageinfo ) {
			if ( key === 'commonmetadata' ) {
				this.imageinfo.metadata = Object.assign(
					this.imageinfo.metadata || {},
					mw.UploadWizardUpload.flattenMetadata( imageinfo[ key ], true )
				);
			} else if ( key !== 'metadata' ) {
				this.imageinfo[ key ] = imageinfo[ key ];
			}
		}
	};

	/**
	 * Convert API metadata, a list of `{ name, value }` pairs, into an object, recursively.
	 *
	 * @param {Object[]} pairs
	 * @param {boolean} [lowercase] Lowercase the top-level names
	 * @return {Object}
	 */
	mw.UploadWizardUpload.flattenMetadata = function ( pairs, lowercase ) {
		const result = {};
		( pairs || [] ).forEach( ( pair ) => {
			if ( pair ) {
				const name = lowercase ? pair.name.toLowerCase() : pair.name;
				result[ name ] = Array.isArray( pair.value ) ?
					mw.UploadWizardUpload.flattenMetadata( pair.value ) :
					pair.value;
			}
		} );
		return result;
	};

	/**
	 * Get a single string from a metadata value that may be multilingual
	 * (`{ 'x-default': …, de: …, _type: 'lang' }`).
	 *
	 * @param {string|Object|undefined} value
	 * @return {string|undefined} The default, user language or first translation
	 */
	mw.UploadWizardUpload.getMetadataText = function ( value ) {
		if ( value === null || typeof value !== 'object' ) {
			return value;
		}
		// eslint-disable-next-line no-underscore-dangle
		if ( value._type !== 'lang' ) {
			return undefined;
		}
		const lang = mw.config.get( 'wgUserLanguage' );
		const first = Object.keys( value ).find( ( key ) => key !== '_type' );
		return value[ 'x-default' ] || value[ lang ] || value[ first ];
	};

	/**
	 * Get information about stashed images
	 *
	 * See API documentation for prop=stashimageinfo for what 'props' can contain
	 *
	 * @param {Function} callback Called with null if failure, with imageinfo data structure if success
	 * @param {Array} props Properties to extract
	 * @param {number} [width] Width of thumbnail. Will force 'url' to be added to props
	 * @param {number} [height] Height of thumbnail. Will force 'url' to be added to props
	 */
	mw.UploadWizardUpload.prototype.getStashImageInfo = function ( callback, props, width, height ) {
		const params = {
			prop: 'stashimageinfo',
			siifilekey: this.fileKey,
			siiprop: props.join( '|' )
		};

		function ok( data ) {
			if ( !data || !data.query || !data.query.stashimageinfo ) {
				mw.log.warn( 'mw.UploadWizardUpload::getStashImageInfo> No data?' );
				callback( null );
				return;
			}
			callback( data.query.stashimageinfo );
		}

		function err( code ) {
			mw.log.warn( 'mw.UploadWizardUpload::getStashImageInfo> ' + code );
			callback( null );
		}

		if ( props === undefined ) {
			props = [];
		}

		if ( width !== undefined || height !== undefined ) {
			if ( !props.includes( 'url' ) ) {
				props.push( 'url' );
			}
			if ( width !== undefined ) {
				params.siiurlwidth = width;
			}
			if ( height !== undefined ) {
				params.siiurlheight = height;
			}
		}

		this.api.get( params ).then( ok, err );
	};

	/**
	 * Get information about published images
	 * (There is some overlap with getStashedImageInfo, but it's different at every stage so it's clearer to have separate functions)
	 * See API documentation for prop=imageinfo for what 'props' can contain
	 *
	 * @param {Function} callback Called with null if failure, with imageinfo data structure if success
	 * @param {Array} props Properties to extract
	 * @param {number} [width] Width of thumbnail. Will force 'url' to be added to props
	 * @param {number} [height] Height of thumbnail. Will force 'url' to be added to props
	 */
	mw.UploadWizardUpload.prototype.getImageInfo = function ( callback, props, width, height ) {
		const requestedTitle = this.title.getPrefixedText();

		function ok( data ) {
			let found;

			if ( data && data.query && data.query.pages ) {
				found = false;
				Object.keys( data.query.pages ).forEach( ( pageId ) => {
					const page = data.query.pages[ pageId ];
					if ( page.title && page.title === requestedTitle && page.imageinfo ) {
						found = true;
						callback( page.imageinfo );
						return false;
					}
				} );
				if ( found ) {
					return;
				}
			}

			mw.log.warn( 'mw.UploadWizardUpload::getImageInfo> No data matching ' + requestedTitle + ' ?' );
			callback( null );
		}

		function err( code ) {
			mw.log.warn( 'mw.UploadWizardUpload::getImageInfo> ' + code );
			callback( null );
		}

		if ( props === undefined ) {
			props = [];
		}

		const params = {
			prop: 'imageinfo',
			titles: requestedTitle,
			iiprop: props.join( '|' )
		};

		if ( width !== undefined || height !== undefined ) {
			if ( !props.includes( 'url' ) ) {
				props.push( 'url' );
			}
			if ( width !== undefined ) {
				params.iiurlwidth = width;
			}
			if ( height !== undefined ) {
				params.iiurlheight = height;
			}
		}

		this.api.get( params ).then( ok, err );
	};

	/**
	 * Get the upload handler per browser capabilities
	 *
	 * @return {mw.ApiUploadFormDataHandler|mw.ApiUploadPostHandler} upload handler object
	 */
	mw.UploadWizardUpload.prototype.getUploadHandler = function () {
		let constructor; // must be the name of a function in 'mw' namespace

		if ( !this.uploadHandler ) {
			constructor = 'ApiUploadFormDataHandler';
			if ( mw.UploadWizard.config.debug ) {
				mw.log( 'mw.UploadWizard::getUploadHandler> ' + constructor );
			}
			if ( this.file.fromURL ) {
				constructor = 'ApiUploadPostHandler';
			}
			this.uploadHandler = new mw[ constructor ]( this, this.api );
		}
		return this.uploadHandler;
	};

	/**
	 * Explicitly fetch a thumbnail for a stashed upload of the desired width.
	 *
	 * @private
	 * @param {number} width Desired width of thumbnail
	 * @param {number} height Maximum height of thumbnail
	 * @return {jQuery.Promise} Promise resolved with a HTMLImageElement, or null if thumbnail
	 *     couldn't be generated
	 */
	mw.UploadWizardUpload.prototype.getApiThumbnail = function ( width, height ) {
		const deferred = $.Deferred();

		function thumbnailPublisher( thumbnails ) {
			if ( thumbnails === null ) {
				// the api call failed somehow, no thumbnail data.
				deferred.resolve( null );
			} else {
				// ok, the api callback has returned us information on where the thumbnail(s) ARE, but that doesn't mean
				// they are actually there yet. Keep trying to set the source ( which should trigger "error" or "load" event )
				// on the image. If it loads publish the event with the image. If it errors out too many times, give up and publish
				// the event with a null.
				thumbnails.forEach( ( thumb ) => {
					if ( thumb.thumberror || ( !( thumb.thumburl && thumb.thumbwidth && thumb.thumbheight ) ) ) {
						mw.log.warn( 'mw.UploadWizardUpload::getThumbnail> Thumbnail error or missing information' );
						deferred.resolve( null );
						return;
					}

					// try to load this image with exponential backoff
					// if the delay goes past 8 seconds, it gives up and publishes the event with null
					let timeoutMs = 100;
					const image = document.createElement( 'img' );
					image.width = thumb.thumbwidth;
					image.height = thumb.thumbheight;

					// executing this should cause a .load() or .error() event on the image
					function setSrc() {
						// IE 11 and Opera 12 will not, ever, re-request an image that they have already loaded
						// once, regardless of caching headers. Append bogus stuff to the URL to make it work.
						image.src = thumb.thumburl + '?' + Math.random();
					}

					$( image )
						.on( 'load', () => {
							// publish the image to anyone who wanted it
							deferred.resolve( image );
						} )
						.on( 'error', () => {
							// retry with exponential backoff
							if ( timeoutMs < 8000 ) {
								setTimeout( () => {
									timeoutMs = timeoutMs * 2 + Math.round( Math.random() * ( timeoutMs / 10 ) );
									setSrc();
								}, timeoutMs );
							} else {
								deferred.resolve( null );
							}
						} );

					// and, go!
					setSrc();
				} );
			}
		}

		if ( this.state !== 'complete' ) {
			this.getStashImageInfo( thumbnailPublisher, [ 'url' ], width, height );
		} else {
			this.getImageInfo( thumbnailPublisher, [ 'url' ], width, height );
		}

		return deferred.promise();
	};

	/**
	 * Return the orientation of the image in degrees. Relies on metadata that
	 * may have been extracted at filereader stage, or after the upload when we fetch metadata. Default returns 0.
	 *
	 * @return {number} orientation in degrees: 0, 90, 180 or 270
	 */
	mw.UploadWizardUpload.prototype.getOrientationDegrees = function () {
		let orientation = 0;
		if ( this.imageinfo && this.imageinfo.metadata && this.imageinfo.metadata.orientation ) {
			switch ( this.imageinfo.metadata.orientation ) {
				case 8:
					// 'top left' -> 'left bottom'
					orientation = 90;
					break;
				case 3:
					// 'top left' -> 'bottom right'
					orientation = 180;
					break;
				case 6:
					// 'top left' -> 'right top'
					orientation = 270;
					break;
				default:
					// 'top left' -> 'top left'
					orientation = 0;
					break;

			}
		}
		return orientation;
	};

	/**
	 * Fit an image into width & height constraints with scaling factor
	 *
	 * @private
	 * @param {HTMLImageElement} image
	 * @param {Object} constraints Width & height properties
	 * @return {number}
	 */
	mw.UploadWizardUpload.prototype.getScalingFromConstraints = function ( image, constraints ) {
		let scaling = 1;
		Object.keys( constraints ).forEach( ( dim ) => {
			const constraint = constraints[ dim ];
			if ( constraint && image[ dim ] > constraint ) {
				const s = constraint / image[ dim ];
				if ( s < scaling ) {
					scaling = s;
				}
			}
		} );
		return scaling;
	};

	/**
	 * Given an image (already loaded), dimension constraints
	 * return canvas object scaled & transformed ( & rotated if metadata indicates it's needed )
	 *
	 * @deprecated 1.41 browsers apply orientation themselves since 2020. Remove this in 2026'ish
	 * @private
	 * @param {HTMLImageElement} image
	 * @param {Object} constraints Width & height constraints
	 * @return {HTMLCanvasElement|null}
	 */
	mw.UploadWizardUpload.prototype.getTransformedCanvasElement = function ( image, constraints ) {
		let angle, rotation = 0;

		// if this wiki can rotate images to match their EXIF metadata,
		// we should do the same in our preview if the browser does not apply it already
		if ( mw.config.get( 'wgFileCanRotate' ) ) {
			angle = this.getOrientationDegrees();
			rotation = angle ? 360 - angle : 0;
		}

		let scaleConstraints;
		// swap scaling constraints if needed by rotation...
		if ( rotation === 90 || rotation === 270 ) {
			scaleConstraints = {};
			if ( 'height' in constraints ) {
				scaleConstraints.width = constraints.height;
			}
			if ( 'width' in constraints ) {
				scaleConstraints.height = constraints.width;
			}
		}

		const scaling = this.getScalingFromConstraints( image, scaleConstraints );

		const width = image.width * scaling;
		const height = image.height * scaling;

		let dimensions = { width: width, height: height };
		if ( rotation === 90 || rotation === 270 ) {
			dimensions = { width: height, height: width };
		}

		// Start drawing at offset 0,0
		const dx = 0;
		const dy = 0;

		let x, y;
		switch ( rotation ) {
			// If a rotation is applied, the direction of the axis
			// changes as well. You can derive the values below by
			// drawing on paper an axis system, rotate it and see
			// where the positive axis direction is
			case 90:
				x = dx;
				y = dy - height;
				break;
			case 180:
				x = dx - width;
				y = dy - height;
				break;
			case 270:
				x = dx - width;
				y = dy;
				break;
			default:
				x = dx;
				y = dy;
				break;
		}

		const $canvas = $( '<canvas>' ).attr( dimensions );
		const ctx = $canvas[ 0 ].getContext( '2d' );
		ctx.clearRect( dx, dy, width, height );
		ctx.rotate( rotation / 180 * Math.PI );
		try {
			// Calling #drawImage likes to throw all kinds of ridiculous exceptions in various browsers,
			// including but not limited to:
			// * (Firefox) NS_ERROR_NOT_AVAILABLE:
			// * (Internet Explorer / Edge) Not enough storage is available to complete this operation.
			// * (Internet Explorer / Edge) Unspecified error.
			// * (Internet Explorer / Edge) The GPU device instance has been suspended. Use GetDeviceRemovedReason to determine the appropriate action.
			// * (Safari) IndexSizeError: Index or size was negative, or greater than the allowed value.
			// There is nothing we can do about this. It's okay though, there just won't be a thumbnail.
			ctx.drawImage( image, x, y, width, height );
		} catch ( err ) {
			return null;
		}

		return $canvas;
	};

	/**
	 * Return a browser-scaled image element, given an image and constraints.
	 *
	 * @private
	 * @param {HTMLImageElement} image
	 * @param {Object} constraints Width and height properties
	 * @return {HTMLImageElement} with same src, but different attrs
	 */
	mw.UploadWizardUpload.prototype.getBrowserScaledImageElement = function ( image, constraints ) {
		const scaling = this.getScalingFromConstraints( image, constraints );
		return $( '<img>' )
			.attr( {
				width: parseInt( image.width * scaling, 10 ),
				height: parseInt( image.height * scaling, 10 ),
				src: image.src
			} );
	};

	/**
	 * Return an element suitable for the preview of a certain size. Uses canvas when possible
	 *
	 * @private
	 * @param {HTMLImageElement|HTMLCanvasElement} image
	 * @param {number} width
	 * @param {number} height
	 * @return {HTMLCanvasElement|HTMLImageElement}
	 */
	mw.UploadWizardUpload.prototype.getScaledImageElement = function ( image, width, height ) {
		const constraints = {};

		if ( width ) {
			constraints.width = width;
		}
		if ( height ) {
			constraints.height = height;
		}

		if ( image instanceof HTMLCanvasElement ) {
			const scaling = this.getScalingFromConstraints( image, constraints );
			return $( image ).css( {
				width: Math.round( image.width * scaling ),
				height: Math.round( image.height * scaling )
			} );
		}

		if ( mw.canvas.isAvailable() && !CSS.supports( 'image-orientation', 'from-image' ) ) {
			const transform = this.getTransformedCanvasElement( image, constraints );
			if ( transform ) {
				return transform;
			}
		}

		// No canvas support or canvas drawing failed mysteriously, fall back
		return this.getBrowserScaledImageElement( image, constraints );
	};

	/**
	 * Acquire a thumbnail for this upload.
	 *
	 * @param {number} width
	 * @param {number} height
	 * @return {jQuery.Promise} Promise resolved with the HTMLImageElement or HTMLCanvasElement
	 *   containing a thumbnail, or resolved with `null` when one can't be produced
	 */
	mw.UploadWizardUpload.prototype.getThumbnail = function ( width, height ) {
		const deferred = $.Deferred();

		if ( this.thumbnailPromise[ width + 'x' + height ] ) {
			return this.thumbnailPromise[ width + 'x' + height ];
		}
		this.thumbnailPromise[ width + 'x' + height ] = deferred.promise();

		/**
		 * @param {HTMLImageElement|HTMLCanvasElement|null} image
		 */
		const imageCallback = ( image ) => {
			if ( image === null ) {
				this.ui.setStatus( 'mwe-upwiz-thumbnail-failed' );
				deferred.resolve( image );
				return;
			}

			image = this.getScaledImageElement( image, width, height );
			deferred.resolve( image );
		};

		// Generate the preview at the device's pixel density
		const dpr = window.devicePixelRatio || 1;
		this.extractMetadataFromJpegMeta()
			.then( this.makePreview.bind( this, Math.round( width * dpr ) ) )
			.then(
				imageCallback,
				() => {
					// Can't generate the thumbnail locally, get the thumbnail via API after
					// the file is uploaded. Queries are cached, so if this thumbnail was
					// already fetched for some reason, we'll get it immediately.
					if ( this.state !== 'new' && this.state !== 'transporting' && this.state !== 'error' ) {
						this.getApiThumbnail( width, height ).then( imageCallback );
					} else {
						this.once( 'success', () => {
							this.getApiThumbnail( width, height ).then( imageCallback );
						} );
					}
				}
			);

		return this.thumbnailPromise[ width + 'x' + height ];
	};

	/**
	 * Notification that the file input has changed and it's fine...set info.
	 */
	mw.UploadWizardUpload.prototype.fileChangedOk = function () {
		this.ui.fileChangedOk( this.imageinfo, this.file );
	};

	/**
	 * Make a preview for the file.
	 *
	 * @private
	 * @param {number} width
	 * @return {jQuery.Promise} Promise resolved with an HTMLImageElement or HTMLCanvasElement
	 */
	mw.UploadWizardUpload.prototype.makePreview = function ( width ) {
		const deferred = $.Deferred();

		// do preview if we can
		if ( this.isPreviewable() ) {
			if ( this.isVideo() ) {
				this.makeVideoPreview( width, deferred );
			} else if ( window.createImageBitmap && CSS.supports( 'image-orientation', 'from-image' ) ) {
				// Avoids a full-resolution decode to make a thumbnail
				this.makeBitmapPreview( width, deferred );
			} else {
				this.makeFileReaderPreview( deferred );
			}
		} else {
			deferred.reject();
		}

		return deferred.promise();
	};

	/**
	 * Draw a video frame or bitmap into a canvas of the given size.
	 *
	 * @private
	 * @param {HTMLVideoElement|ImageBitmap} source
	 * @param {number} width
	 * @param {number} height
	 * @return {HTMLCanvasElement}
	 */
	mw.UploadWizardUpload.prototype.drawPreviewCanvas = function ( source, width, height ) {
		const canvas = document.createElement( 'canvas' );
		canvas.width = width;
		canvas.height = height;
		canvas.getContext( '2d' ).drawImage( source, 0, 0, width, height );
		return canvas;
	};

	/**
	 * Make a preview by opening the video and grabbing a frame via canvas.
	 *
	 * @private
	 * @param {number} width
	 * @param {jQuery.Deferred} deferred
	 */
	mw.UploadWizardUpload.prototype.makeVideoPreview = function ( width, deferred ) {
		let first = true;
		const video = document.createElement( 'video' );

		video.addEventListener( 'loadedmetadata', () => {
			// seek 2 seconds into video or to half if shorter
			video.currentTime = Math.min( 2, video.duration / 2 );
			video.volume = 0;
		} );
		video.addEventListener( 'seeked', () => {
			// Firefox 16 sometimes does not work on first seek, seek again
			if ( first ) {
				first = false;
				video.currentTime = Math.min( 2, video.duration / 2 );

			} else {
				// Chrome sometimes shows black frames if grabbing right away.
				// wait 500ms before grabbing frame
				setTimeout( () => {
					const height = Math.round( width * video.videoHeight / video.videoWidth );
					try {
						// More ridiculous exceptions, see the comment in #getTransformedCanvasElement
						deferred.resolve( this.drawPreviewCanvas( video, width, height ) );
					} catch ( err ) {
						deferred.reject();
					}
					this.URL().revokeObjectURL( video.src );
				}, 500 );
			}
		} );
		const url = this.URL().createObjectURL( this.file );
		video.src = url;
		// If we can't get a frame within 10 seconds, something is probably seriously wrong.
		// This can happen for broken files where we can't actually seek to the time we wanted.
		setTimeout( () => {
			deferred.reject();
			this.URL().revokeObjectURL( video.src );
		}, 10000 );
	};

	/**
	 * Make a preview by decoding the file directly to a thumbnail-sized bitmap via canvas
	 *
	 * @private
	 * @param {number} width
	 * @param {jQuery.Deferred} deferred
	 */
	mw.UploadWizardUpload.prototype.makeBitmapPreview = function ( width, deferred ) {
		// eslint-disable-next-line compat/compat
		window.createImageBitmap( this.file, { resizeWidth: width, resizeQuality: 'medium', imageOrientation: 'from-image' } ).then( ( bitmap ) => {
			try {
				// Don't trust resizeWidth to have been honoured. (Images smaller than
				// resizeWidth are upscaled by it already, which is accepted here.)
				const scale = Math.min( 1, width / bitmap.width );
				return this.drawPreviewCanvas( bitmap, Math.round( bitmap.width * scale ), Math.round( bitmap.height * scale ) );
			} finally {
				bitmap.close();
			}
		} ).then( ( canvas ) => {
			deferred.resolve( canvas );
		} ).catch( ( err ) => {
			// Either createImageBitmap or the canvas draw can fail (some file formats make
			// createImageBitmap reject)
			mw.log.warn( 'mw.UploadWizardUpload::makeBitmapPreview> ' + err );
			this.makeFileReaderPreview( deferred );
		} );
	};

	/**
	 * Generate a preview by reading the file into a data URL for <img> to decode
	 *
	 * @private
	 * @param {jQuery.Deferred} deferred
	 */
	mw.UploadWizardUpload.prototype.makeFileReaderPreview = function ( deferred ) {
		const dataUrlReader = new FileReader();
		dataUrlReader.onload = () => {
			this.loadImage( dataUrlReader.result, deferred );
		};
		dataUrlReader.onerror = () => {
			deferred.reject();
		};
		dataUrlReader.readAsDataURL( this.file );
	};

	/**
	 * Loads an image preview.
	 *
	 * @param {string} url
	 * @param {jQuery.Deferred} deferred
	 */
	mw.UploadWizardUpload.prototype.loadImage = function ( url, deferred ) {
		const image = document.createElement( 'img' );
		image.onload = function () {
			deferred.resolve( image );
		};
		image.onerror = function () {
			deferred.reject();
		};
		try {
			image.src = url;
		} catch ( er ) {
			// On Internet Explorer 11 and Edge, this occasionally causes an exception (possibly
			// localised) like "Not enough storage is available to complete this operation". (T136239)
			deferred.reject();
		}
	};

	/**
	 * Check if the file is previewable.
	 *
	 * @return {boolean}
	 */
	mw.UploadWizardUpload.prototype.isPreviewable = function () {
		return this.file && mw.fileApi.isPreviewableFile( this.file );
	};

	/**
	 * Finds the right URL object to use.
	 *
	 * @return {URL}
	 */
	mw.UploadWizardUpload.prototype.URL = function () {
		// This functionality is missing on IE 11

		return window.URL || window.webkitURL || window.mozURL;
	};

	/**
	 * Checks if this upload is a video.
	 *
	 * @return {boolean}
	 */
	mw.UploadWizardUpload.prototype.isVideo = function () {
		return mw.fileApi.isPreviewableVideo( this.file );
	};

}( mw.uploadWizard ) );
