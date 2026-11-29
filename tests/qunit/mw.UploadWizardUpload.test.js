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
	QUnit.module( 'mw.UploadWizardUpload', QUnit.newMwEnvironment() );

	function createUpload( filename ) {
		const oldconf = mw.UploadWizard.config;

		mw.UploadWizard.config = {};

		const upload = new mw.UploadWizardUpload( {
			api: {
				defaults: {
					ajax: {}
				}
			}
		}, {
			name: filename
		} );

		mw.UploadWizard.config = oldconf;

		return upload;
	}

	QUnit.test( 'constructor sense-check', ( assert ) => {
		const upload = createUpload();

		assert.true( !!upload );
	} );

	QUnit.test( 'getBasename', ( assert ) => {
		let upload;

		upload = createUpload( 'path/to/filename.png' );
		assert.strictEqual( upload.getBasename(), 'filename.png', 'Path is stripped' );

		upload = createUpload( 'filename.png' );
		assert.strictEqual( upload.getBasename(), 'filename.png', 'Only filename is left alone' );

		upload = createUpload( '///////////' );
		assert.strictEqual( upload.getBasename(), '', 'Nonsensical path is just removed' );
	} );

	QUnit.test( 'extractImageInfo reads commonmetadata', ( assert ) => {
		const upload = createUpload( 'file.webp' );
		upload.imageinfo.metadata = { orientation: 6 };
		upload.extractImageInfo( {
			width: 640,
			metadata: [
				{ name: 'width', value: 640 },
				{ name: 'media-metadata', value: [
					{ name: 'DateTimeOriginal', value: '2026:01:02 03:04:05' }
				] }
			],
			commonmetadata: [
				{ name: 'DateTimeOriginal', value: '2026:01:02 03:04:05' },
				{ name: 'GPSLatitude', value: 52.5 },
				{ name: 'ImageDescription', value: [
					{ name: 'de', value: 'Hallo' },
					{ name: 'x-default', value: 'Hello' },
					{ name: '_type', value: 'lang' }
				] }
			]
		} );
		assert.deepEqual( upload.imageinfo.metadata, {
			orientation: 6,
			datetimeoriginal: '2026:01:02 03:04:05',
			gpslatitude: 52.5,
			imagedescription: { de: 'Hallo', 'x-default': 'Hello', _type: 'lang' }
		}, 'commonmetadata is flattened recursively, raw metadata is ignored' );
		assert.strictEqual( upload.imageinfo.width, 640, 'Other keys are copied' );
		assert.false( 'commonmetadata' in upload.imageinfo, 'commonmetadata is not copied verbatim' );
	} );

	QUnit.test( 'getMetadataText', ( assert ) => {
		const getMetadataText = mw.UploadWizardUpload.getMetadataText;
		mw.config.set( 'wgUserLanguage', 'fr' );
		assert.strictEqual( getMetadataText( 'Plain' ), 'Plain', 'Plain string' );
		assert.strictEqual( getMetadataText( undefined ), undefined, 'Missing value' );
		assert.strictEqual( getMetadataText( { de: 'Hallo', 'x-default': 'Hello', _type: 'lang' } ), 'Hello', 'Default language' );
		assert.strictEqual( getMetadataText( { de: 'Hallo', fr: 'Bonjour', _type: 'lang' } ), 'Bonjour', 'User language' );
		assert.strictEqual( getMetadataText( { _type: 'lang', de: 'Hallo' } ), 'Hallo', 'First translation' );
		assert.strictEqual( getMetadataText( { 0: 'a', _type: 'ol' } ), undefined, 'Not multilingual' );
	} );

	QUnit.test( 'setError shows retry button on http error', ( assert ) => {
		const upload = createUpload( 'file.png' );
		upload.setError( 'http', 'Network failure' );
		assert.true(
			$.contains( upload.ui.$div[ 0 ], upload.ui.retryCtrl.$element[ 0 ] ),
			'Retry button is attached under the upload\'s $div'
		);
	} );

	QUnit.test( 'setError shows retry button on non-http errors', ( assert ) => {
		const upload = createUpload( 'file.png' );
		upload.setError( 'badtoken', 'Bad token' );
		assert.true(
			$.contains( upload.ui.$div[ 0 ], upload.ui.retryCtrl.$element[ 0 ] ),
			'Retry button is attached under the upload\'s $div'
		);
	} );

	QUnit.test( 'retry removes the retry button', ( assert ) => {
		const upload = createUpload( 'file.png' );
		upload.controller.queueUpload = () => {};
		upload.controller.startQueuedUploads = () => {};

		upload.setError( 'http', 'Network failure' );
		assert.true(
			$.contains( upload.ui.$div[ 0 ], upload.ui.retryCtrl.$element[ 0 ] ),
			'Retry button is attached after error'
		);

		upload.retry();
		assert.false(
			$.contains( upload.ui.$div[ 0 ], upload.ui.retryCtrl.$element[ 0 ] ),
			'Retry button is detached after retry'
		);
	} );
}() );
