/*
 * This file is part of the MediaWiki extension UploadWizard.
 *
 * UploadWizard is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * UploadWizard is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with UploadWizard.  If not, see <http://www.gnu.org/licenses/>.
 */

( function () {
	const MAX_SIZE = 50 * 1024 * 1024;

	QUnit.module( 'mw.ApiUploadHandler', QUnit.newMwEnvironment( {
		afterEach: function () {
			// Remove the own property set by stubDigest(), uncovering the browser's again
			delete window.crypto.subtle;
		}
	} ) );

	function createHandler( sandbox, file ) {
		const handler = Object.create( mw.ApiUploadHandler.prototype );
		handler.ignoreWarnings = [];
		handler.upload = {
			file: file,
			state: 'transporting',
			setTransportProgress: sandbox.stub(),
			ui: { setStatus: sandbox.stub() }
		};
		handler.submit = sandbox.stub().returns( $.Deferred().resolve( {} ).promise() );
		handler.setTransported = sandbox.stub();
		handler.setDuplicateError = sandbox.stub();
		return handler;
	}

	/**
	 * Replace crypto.subtle, which only exists in secure contexts, with a fake digest. Starts
	 * with 0b, to also cover the zero padding of the hexadecimal hash.
	 *
	 * @param {Object} sandbox
	 * @return {Function} The digest stub
	 */
	function stubDigest( sandbox ) {
		const digest = sandbox.stub().callsFake( () => Promise.resolve( fakeHash() ) );
		Object.defineProperty( window.crypto, 'subtle', { value: { digest: digest }, configurable: true } );
		return digest;
	}

	function fakeHash() {
		return Uint8Array.of( 0x0b, ...new Array( 19 ).fill( 0xff ) ).buffer;
	}

	const FAKE_SHA1 = '0b' + 'ff'.repeat( 19 );

	function createApi( sandbox, response ) {
		return { get: sandbox.stub().returns( response ) };
	}

	function resolved( data ) {
		return $.Deferred().resolve( data ).promise();
	}

	QUnit.test( 'start shows duplicates found before uploading', async function ( assert ) {
		// T389222
		const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) ),
			duplicates = { 'File:A.jpg': '/wiki/File:A.jpg' };
		handler.findDuplicates = this.sandbox.stub().resolves( duplicates );

		await handler.start();

		assert.true( handler.upload.setTransportProgress.calledWith( 0 ), 'progress reset' );
		assert.deepEqual( handler.setDuplicateError.lastCall.args, [ 'duplicate', null, duplicates, {} ] );
		assert.true( handler.submit.notCalled, 'not uploaded' );
	} );

	QUnit.test( 'start uploads without duplicates', async function ( assert ) {
		const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
		handler.findDuplicates = this.sandbox.stub().resolves( null );

		await handler.start();

		assert.true( handler.submit.calledOnce, 'uploaded' );
		assert.true( handler.setTransported.calledOnceWith( {} ), 'result processed' );
		assert.true( handler.setDuplicateError.notCalled );
	} );

	QUnit.test.each( 'start does nothing for an upload removed while checking', {
		'duplicates found': { 'File:A.jpg': '/wiki/File:A.jpg' },
		'no duplicates': null
	}, async function ( assert, duplicates ) {
		const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
		handler.findDuplicates = this.sandbox.stub().callsFake( async () => {
			handler.upload.state = 'aborted';
			return duplicates;
		} );

		await handler.start();

		assert.true( handler.submit.notCalled, 'not uploaded' );
		assert.true( handler.setDuplicateError.notCalled, 'no error shown' );
	} );

	QUnit.test( 'findDuplicates looks for files with the same SHA-1', async function ( assert ) {
		stubDigest( this.sandbox );
		const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
		handler.api = createApi( this.sandbox, resolved( { query: { allimages: [
			{ title: 'File:A.jpg', descriptionurl: '/wiki/File:A.jpg' }
		] } } ) );

		assert.deepEqual( await handler.findDuplicates(), { 'File:A.jpg': '/wiki/File:A.jpg' } );
		assert.true( handler.api.get.calledOnce, 'looked up once' );
		assert.propContains( handler.api.get.firstCall.args[ 0 ], {
			action: 'query',
			list: 'allimages',
			aisha1: FAKE_SHA1,
			aiprop: 'url'
		} );
		assert.true( handler.upload.ui.setStatus.calledWith( 'mwe-upwiz-checking-duplicates' ), 'status shown' );
	} );

	QUnit.test( 'findDuplicates hashes the file contents with SHA-1', async function ( assert ) {
		// crypto.subtle only exists in secure contexts
		if ( window.isSecureContext ) {
			const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
			handler.api = createApi( this.sandbox, resolved( { query: { allimages: [] } } ) );

			await handler.findDuplicates();

			assert.strictEqual( handler.api.get.firstCall.args[ 0 ].aisha1, '0beec7b5ea3f0fdbc95d0dd47f3c5bc275da8a33' );
		} else {
			assert.expect( 0 );
		}
	} );

	QUnit.test.each( 'findDuplicates returns null when', {
		'nothing was found': [ () => resolved( { query: { allimages: [] } } ) ],
		'the result has no images': [ () => resolved( { query: {} } ) ],
		'the lookup fails': [ () => $.Deferred().reject( 'http', {} ).promise() ]
	}, async function ( assert, [ response ] ) {
		stubDigest( this.sandbox );
		const handler = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
		handler.api = createApi( this.sandbox, response() );

		assert.strictEqual( await handler.findDuplicates(), null );
		assert.true( handler.api.get.calledOnce, 'looked up' );
	} );

	QUnit.test.each( 'findDuplicates skips the check', {
		'duplicate warning ignored': { file: new Blob( [ 'foo' ] ), ignored: true },
		'not a file, e.g. upload from URL': { file: {} },
		'file over the size limit': {
			file: Object.defineProperty( new Blob( [ 'foo' ] ), 'size', { value: MAX_SIZE + 1 } )
		},
		'no crypto.subtle': { file: new Blob( [ 'foo' ] ), noCrypto: true }
	}, async function ( assert, { file, ignored, noCrypto } ) {
		const digest = stubDigest( this.sandbox ),
			handler = createHandler( this.sandbox, file );
		handler.api = createApi( this.sandbox, resolved( { query: { allimages: [] } } ) );
		if ( noCrypto ) {
			Object.defineProperty( window.crypto, 'subtle', { value: undefined, configurable: true } );
		}
		if ( ignored ) {
			handler.ignoreWarning( 'duplicate' );
		}

		assert.strictEqual( await handler.findDuplicates(), null );
		assert.true( digest.notCalled, 'not hashed' );
		assert.true( handler.api.get.notCalled, 'not looked up' );
		assert.true( handler.upload.ui.setStatus.notCalled, 'not shown as checking' );
	} );

	QUnit.test( 'findDuplicates checks files of exactly the size limit', async function ( assert ) {
		const digest = stubDigest( this.sandbox ),
			handler = createHandler(
				this.sandbox,
				Object.defineProperty( new Blob( [ 'foo' ] ), 'size', { value: MAX_SIZE } )
			);
		handler.api = createApi( this.sandbox, resolved( { query: { allimages: [] } } ) );

		await handler.findDuplicates();

		assert.true( digest.calledOnce, 'hashed' );
		assert.true( handler.api.get.calledOnce, 'looked up' );
	} );

	QUnit.test( 'findDuplicates hashes one file at a time', async function ( assert ) {
		const digest = stubDigest( this.sandbox ),
			first = createHandler( this.sandbox, new Blob( [ 'a' ] ) ),
			second = createHandler( this.sandbox, new Blob( [ 'b' ] ) ),
			wait = ( ms ) => new Promise( ( resolve ) => {
				setTimeout( resolve, ms );
			} );
		let release;
		digest.onFirstCall().returns( new Promise( ( resolve ) => {
			release = resolve;
		} ) );
		first.api = second.api = createApi( this.sandbox, resolved( { query: { allimages: [] } } ) );

		const both = Promise.all( [ first.findDuplicates(), second.findDuplicates() ] );
		while ( digest.callCount < 1 ) {
			await wait( 5 );
		}
		await wait( 50 );
		assert.strictEqual( digest.callCount, 1, 'second file waits for the first' );

		release( fakeHash() );
		await both;
		assert.strictEqual( digest.callCount, 2, 'second file hashed afterwards' );
	} );

	QUnit.test( 'findDuplicates still checks the next file after hashing fails', async function ( assert ) {
		const digest = stubDigest( this.sandbox ),
			failing = createHandler( this.sandbox, new Blob( [ 'foo' ] ) ),
			next = createHandler( this.sandbox, new Blob( [ 'foo' ] ) );
		digest.onFirstCall().rejects( new Error( 'out of memory' ) );
		failing.api = createApi( this.sandbox );
		next.api = createApi( this.sandbox, resolved( { query: { allimages: [] } } ) );

		const [ first, second ] = await Promise.all( [ failing.findDuplicates(), next.findDuplicates() ] );

		assert.strictEqual( first, null );
		assert.true( failing.api.get.notCalled, 'no lookup without a hash' );
		assert.strictEqual( second, null );
		assert.true( next.api.get.calledOnce, 'next file looked up' );
	} );
}() );
